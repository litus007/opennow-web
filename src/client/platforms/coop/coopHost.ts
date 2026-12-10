import type { CoopGuestInfo, CoopPadState, CoopServerMessage, CoopSignalData } from "@shared/coop";

import { createCoopPads, type CoopPad, type CoopPads } from "./coopPads";
import {
  classifyCoopQuality,
  EMPTY_POOR_TRACKER,
  pickCoopStats,
  readCoopQuality,
  trackCoopPoorLink,
  type CoopPoorTracker,
  type CoopQuality,
  type CoopRawStats,
  type CoopStatEntry,
} from "./coopQuality";
import { COOP_MAX_AUDIO_BITRATE, COOP_MAX_VIDEO_BITRATE, limitSender } from "./senderLimits";

/** How often the host looks at the link to each guest. */
const QUALITY_SAMPLE_MS = 3_000;

/**
 * The host side of local co-op. The host keeps the NVIDIA session and its
 * screen; each guest gets a peer connection that carries the video, the audio
 * and a data channel with the guest's controller. The guest's controller lands
 * in a virtual pad, so the game sees an extra physical controller.
 */
export interface CoopHostGuest extends CoopGuestInfo {
  connected: boolean;
  /** Controller slot of the guest: 1 to 3. */
  slot: number;
  /** Link to this guest, from the host's own peer connection. */
  quality?: CoopQuality;
  /** True when the link stayed bad long enough to warn the host. */
  slow?: boolean;
}

export type CoopHostStatus = "connecting" | "waiting" | "live" | "closed" | "error";

export interface CoopHostState {
  status: CoopHostStatus;
  code: string | null;
  guests: CoopHostGuest[];
  message?: string;
}

export interface CoopPeerContext {
  peer: CoopGuestInfo;
  /** Controller slot the guest took: 1 to 3. */
  slot: number;
}

export interface CoopHostOptions {
  stream: MediaStream;
  url: string;
  name?: string;
  onState?: (state: CoopHostState) => void;
  /** A test can hand back its own peer, with its own `getStats`. */
  createPeer?: (context: CoopPeerContext) => RTCPeerConnection;
  createSocket?: (url: string) => WebSocket;
}

export interface CoopHost {
  close(): void;
}

interface GuestPeer {
  peer: CoopGuestInfo;
  connection: RTCPeerConnection;
  pad: CoopPad | null;
  slot: number;
  connected: boolean;
  applyBitrateCaps: () => void;
  quality?: CoopQuality;
  previousStats?: CoopRawStats;
  poor: CoopPoorTracker;
}

function defaultPeer(): RTCPeerConnection {
  // Host candidates on the same network are enough; no STUN server is needed.
  return new RTCPeerConnection({ iceServers: [] });
}

function safeParse(raw: unknown): CoopPadState | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as CoopPadState;
    if (!parsed || !Array.isArray(parsed.b) || !Array.isArray(parsed.a)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function startCoopHost(options: CoopHostOptions): CoopHost {
  const createPeer = options.createPeer ?? (() => defaultPeer());
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url));
  const pads: CoopPads = createCoopPads();

  let state: CoopHostState = { status: "connecting", code: null, guests: [] };
  let socket: WebSocket | null = null;
  let closed = false;
  const guests = new Map<string, GuestPeer>();
  let qualityTimer: number | undefined;

  const freeSlot = (): number | null => {
    const used = new Set([...guests.values()].map((entry) => entry.slot));
    for (let slot = 1; slot <= 3; slot += 1) {
      if (!used.has(slot)) return slot;
    }
    return null;
  };

  const emit = (patch: Partial<CoopHostState>): void => {
    state = { ...state, ...patch };
    options.onState?.({ ...state, guests: state.guests.map((guest) => ({ ...guest })) });
  };

  const send = (message: unknown): void => {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(message));
  };

  const sendSignal = (to: string, data: CoopSignalData): void => {
    send({ t: "signal", to, data });
  };

  const refreshGuests = (): void => {
    emit({
      guests: [...guests.values()].map((entry) => ({
        ...entry.peer,
        connected: entry.connected,
        slot: entry.slot,
        quality: entry.quality,
        slow: entry.poor.warned,
      })),
    });
  };

  /** Reads one report of a connection and keeps the video counters to compare. */
  const sampleConnection = async (entry: GuestPeer): Promise<void> => {
    let report: RTCStatsReport;
    try {
      report = await entry.connection.getStats();
    } catch {
      return;
    }
    const entries: CoopStatEntry[] = [];
    report.forEach((item) => {
      entries.push(item as unknown as CoopStatEntry);
    });
    // Video only: the audio track has its own report and its loss is no guide.
    const { sent, remote } = pickCoopStats(entries);
    const current: CoopRawStats = { ...sent, ...remote };
    const quality = classifyCoopQuality(readCoopQuality(current, entry.previousStats));
    entry.previousStats = current;
    const tracked = trackCoopPoorLink(entry.poor, quality, Date.now());
    entry.poor = tracked.tracker;
    if (entry.quality !== quality || tracked.warnNow) {
      entry.quality = quality;
      refreshGuests();
    }
  };

  const startQualitySampling = (): void => {
    if (qualityTimer !== undefined) return;
    qualityTimer = window.setInterval(() => {
      for (const entry of guests.values()) {
        if (!entry.connected) continue;
        void sampleConnection(entry);
      }
    }, QUALITY_SAMPLE_MS);
  };

  const stopQualitySampling = (): void => {
    if (qualityTimer === undefined) return;
    window.clearInterval(qualityTimer);
    qualityTimer = undefined;
  };

  const attachGuest = (peer: CoopGuestInfo): void => {
    if (guests.has(peer.id)) return;
    const slot = freeSlot();
    if (slot === null) return;
    const connection = createPeer({ peer, slot });
    const pad = pads.padFor(slot);
    pad?.setActive(true);

    // The guest watches over Wi-Fi, so every sender gets a bitrate ceiling.
    const senders = options.stream.getTracks().map((track) => connection.addTrack(track, options.stream));
    const applyBitrateCaps = (): void => {
      for (const sender of senders) {
        const maxBitrate = sender.track?.kind === "audio" ? COOP_MAX_AUDIO_BITRATE : COOP_MAX_VIDEO_BITRATE;
        void limitSender(sender, maxBitrate);
      }
    };

    const channel = connection.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
    channel.onmessage = (event) => {
      const state = safeParse(event.data);
      if (state) pad?.setState(state);
    };

    connection.onicecandidate = (event) => {
      sendSignal(peer.id, { kind: "ice", candidate: event.candidate ? event.candidate.toJSON() : null });
    };
    connection.onconnectionstatechange = () => {
      const entry = guests.get(peer.id);
      if (!entry) return;
      entry.connected = connection.connectionState === "connected";
      // The encodings only exist once the browser has negotiated.
      if (entry.connected) applyBitrateCaps();
      refreshGuests();
      emit({ status: [...guests.values()].some((guest) => guest.connected) ? "live" : "waiting" });
    };

    guests.set(peer.id, { peer, connection, pad, slot, connected: false, applyBitrateCaps, poor: EMPTY_POOR_TRACKER });
    refreshGuests();
    startQualitySampling();

    void (async () => {
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      applyBitrateCaps();
      sendSignal(peer.id, { kind: "offer", sdp: offer.sdp ?? "" });
    })().catch(() => {
      detachGuest(peer.id);
      emit({ status: "error", message: "Could not reach a guest." });
    });
  };

  const detachGuest = (peerId: string): void => {
    const entry = guests.get(peerId);
    if (!entry) return;
    entry.pad?.setActive(false);
    entry.connection.onicecandidate = null;
    entry.connection.onconnectionstatechange = null;
    entry.previousStats = undefined;
    entry.poor = EMPTY_POOR_TRACKER;
    try {
      entry.connection.close();
    } catch {
      // Already closed.
    }
    guests.delete(peerId);
    if (guests.size === 0) {
      stopQualitySampling();
      emit({ status: "waiting" });
    }
    refreshGuests();
  };

  const handleMessage = (message: CoopServerMessage): void => {
    if (message.t === "joined") {
      emit({ status: "waiting", code: message.room });
    } else if (message.t === "peer-join") {
      attachGuest(message.peer);
    } else if (message.t === "peer-leave") {
      detachGuest(message.peerId);
    } else if (message.t === "room-closed") {
      emit({ status: "closed" });
    } else if (message.t === "error") {
      emit({ status: "error", message: message.message });
    } else if (message.t === "signal") {
      const entry = guests.get(message.from);
      if (!entry) return;
      const data = message.data;
      if (data.kind === "answer") {
        void entry.connection
          .setRemoteDescription({ type: "answer", sdp: data.sdp })
          .then(() => entry.applyBitrateCaps())
          .catch(() => undefined);
      } else if (data.kind === "ice" && data.candidate) {
        void entry.connection.addIceCandidate(data.candidate).catch(() => undefined);
      }
    }
  };

  const start = async (): Promise<void> => {
    const query = new URLSearchParams({ role: "host", name: options.name ?? "Host" });
    socket = createSocket(`${options.url}?${query.toString()}`);
    socket.onopen = () => {
      emit({ status: "waiting" });
    };
    socket.onmessage = (event) => {
      try {
        handleMessage(JSON.parse(String(event.data)) as CoopServerMessage);
      } catch {
        // A malformed relay message is not worth a broken session.
      }
    };
    socket.onerror = () => {
      emit({ status: "error", message: "The co-op relay did not answer." });
    };
    socket.onclose = () => {
      socket = null;
      if (closed) return;
      for (const guest of [...guests.keys()]) detachGuest(guest);
      emit({ status: state.status === "error" ? "error" : "closed" });
    };
  };

  void start();

  return {
    close() {
      if (closed) return;
      closed = true;
      send({ t: "leave" });
      stopQualitySampling();
      for (const guest of [...guests.keys()]) detachGuest(guest);
      pads.dispose();
      try {
        socket?.close();
      } catch {
        // Already closed.
      }
      socket = null;
      emit({ status: "closed" });
    },
  };
}
