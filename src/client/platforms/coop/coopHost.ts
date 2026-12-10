import type { CoopGuestInfo, CoopPadState, CoopServerMessage, CoopSignalData } from "@shared/coop";

import { createCoopPads, type CoopPad, type CoopPads } from "./coopPads";

/**
 * The host side of local co-op. The host keeps the NVIDIA session and its
 * screen; each guest gets a peer connection that carries the video, the audio
 * and a data channel with the guest's controller. The guest's controller lands
 * in a virtual pad, so the game sees an extra physical controller.
 */
export interface CoopHostGuest extends CoopGuestInfo {
  connected: boolean;
}

export type CoopHostStatus = "connecting" | "waiting" | "live" | "closed" | "error";

export interface CoopHostState {
  status: CoopHostStatus;
  code: string | null;
  guests: CoopHostGuest[];
  message?: string;
}

export interface CoopHostOptions {
  stream: MediaStream;
  url: string;
  name?: string;
  onState?: (state: CoopHostState) => void;
  createPeer?: () => RTCPeerConnection;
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
  const createPeer = options.createPeer ?? defaultPeer;
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url));
  const pads: CoopPads = createCoopPads();

  let state: CoopHostState = { status: "connecting", code: null, guests: [] };
  let socket: WebSocket | null = null;
  let closed = false;
  const guests = new Map<string, GuestPeer>();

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
      guests: [...guests.values()].map((entry) => ({ ...entry.peer, connected: entry.connected })),
    });
  };

  const attachGuest = (peer: CoopGuestInfo): void => {
    if (guests.has(peer.id)) return;
    const slot = freeSlot();
    if (slot === null) return;
    const connection = createPeer();
    const pad = pads.padFor(slot);
    pad?.setActive(true);

    for (const track of options.stream.getTracks()) {
      connection.addTrack(track, options.stream);
    }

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
      refreshGuests();
      emit({ status: [...guests.values()].some((guest) => guest.connected) ? "live" : "waiting" });
    };

    guests.set(peer.id, { peer, connection, pad, slot, connected: false });
    refreshGuests();

    void (async () => {
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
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
    try {
      entry.connection.close();
    } catch {
      // Already closed.
    }
    guests.delete(peerId);
    if (guests.size === 0) emit({ status: "waiting" });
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
        void entry.connection.setRemoteDescription({ type: "answer", sdp: data.sdp });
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
