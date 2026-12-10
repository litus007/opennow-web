import type { CoopErrorCode, CoopPadState, CoopServerMessage, CoopSignalData } from "@shared/coop";

import {
  classifyCoopQuality,
  pickGuestCoopStats,
  readGuestQuality,
  type CoopQuality,
  type CoopRawStats,
  type CoopStatEntry,
} from "./coopQuality";

/** How often the guest looks at its own connection. */
const QUALITY_SAMPLE_MS = 3_000;

/**
 * The guest side of local co-op. A guest has no NVIDIA account: it receives the
 * host's screen over a direct connection and sends its controller back on a
 * data channel.
 */
export type CoopGuestStatus = "connecting" | "waiting" | "live" | "closed" | "error";

export interface CoopGuestState {
  status: CoopGuestStatus;
  message?: string;
  /** A join failure the page can translate. */
  code?: CoopErrorCode;
}

export interface CoopGuestOptions {
  code: string;
  url: string;
  name?: string;
  onStream?: (stream: MediaStream | null) => void;
  onState?: (state: CoopGuestState) => void;
  /** Called when the quality of this guest's own link changes. */
  onQuality?: (quality: CoopQuality) => void;
  createPeer?: () => RTCPeerConnection;
  createSocket?: (url: string) => WebSocket;
}

export interface CoopGuest {
  /** Sends the controller state; cheap to call often, it skips nothing. */
  sendInput(state: CoopPadState): void;
  close(): void;
}

function defaultPeer(): RTCPeerConnection {
  return new RTCPeerConnection({ iceServers: [] });
}

export function startCoopGuest(options: CoopGuestOptions): CoopGuest {
  const createPeer = options.createPeer ?? defaultPeer;
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url));

  let state: CoopGuestState = { status: "connecting" };
  let socket: WebSocket | null = null;
  let connection: RTCPeerConnection | null = null;
  let channel: RTCDataChannel | null = null;
  let hostId: string | null = null;
  let selfId: string | null = null;
  let closed = false;

  const emit = (next: CoopGuestState): void => {
    // A closed guest is the old one of a remount: it must not speak for the new.
    if (closed) return;
    state = next;
    options.onState?.(next);
  };

  const send = (message: unknown): void => {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(message));
  };

  const sendSignal = (to: string, data: CoopSignalData): void => {
    send({ t: "signal", to, data });
  };

  const attach = (offerSdp: string, from: string): void => {
    hostId = from;
    connection?.close();
    const peer = createPeer();
    connection = peer;

    peer.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      options.onStream?.(stream);
    };
    peer.ondatachannel = (event) => {
      channel = event.channel;
      channel.onopen = () => {
        emit({ status: "live" });
        startQualitySampling();
      };
      channel.onclose = () => {
        if (state.status !== "error") emit({ status: "closed" });
      };
    };
    peer.onicecandidate = (event) => {
      if (!hostId) return;
      sendSignal(hostId, { kind: "ice", candidate: event.candidate ? event.candidate.toJSON() : null });
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") {
        stopQualitySampling();
        emit({ status: "error", message: "The direct connection failed. Are both devices on the same network?" });
      }
    };

    void (async () => {
      await peer.setRemoteDescription({ type: "offer", sdp: offerSdp });
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      sendSignal(from, { kind: "answer", sdp: answer.sdp ?? "" });
    })().catch(() => emit({ status: "error", message: "Could not answer the host." }));
  };

  let qualityTimer: number | undefined;
  let previousStats: CoopRawStats | undefined;
  let quality: CoopQuality | undefined;

  /** Reads this guest's own connection: the video it receives and the delay. */
  const sampleQuality = async (): Promise<void> => {
    if (!connection) return;
    let report: RTCStatsReport;
    try {
      report = await connection.getStats();
    } catch {
      return;
    }
    const entries: CoopStatEntry[] = [];
    report.forEach((item) => {
      entries.push(item as unknown as CoopStatEntry);
    });
    const { received, rttMs } = pickGuestCoopStats(entries);
    const next = classifyCoopQuality(readGuestQuality(received, previousStats, rttMs));
    previousStats = received;
    if (next !== quality) {
      quality = next;
      options.onQuality?.(next);
    }
  };

  const startQualitySampling = (): void => {
    if (qualityTimer !== undefined) return;
    qualityTimer = window.setInterval(() => void sampleQuality(), QUALITY_SAMPLE_MS);
  };

  const stopQualitySampling = (): void => {
    if (qualityTimer === undefined) return;
    window.clearInterval(qualityTimer);
    qualityTimer = undefined;
  };

  const handleMessage = (message: CoopServerMessage): void => {
    if (message.t === "joined") {
      hostId = message.hostId;
      selfId = message.selfId;
      emit({ status: "waiting" });
    } else if (message.t === "signal") {
      if (message.data.kind === "offer") {
        attach(message.data.sdp, message.from);
      } else if (message.data.kind === "ice" && message.data.candidate && connection) {
        void connection.addIceCandidate(message.data.candidate).catch(() => undefined);
      }
    } else if (message.t === "room-closed") {
      emit({ status: "closed" });
    } else if (message.t === "peer-leave" && (selfId === null || message.peerId === selfId)) {
      // The relay tells every guest when any guest leaves. Only this guest's
      // own leave ends its page; another guest going must not close it.
      emit({ status: "closed" });
    } else if (message.t === "error") {
      emit({ status: "error", message: message.message, code: message.code });
    }
  };

  const query = new URLSearchParams({ role: "guest", room: options.code, name: options.name ?? "Guest" });
  socket = createSocket(`${options.url}?${query.toString()}`);
  socket.onmessage = (event) => {
    try {
      handleMessage(JSON.parse(String(event.data)) as CoopServerMessage);
    } catch {
      // Ignore a malformed relay message.
    }
  };
  socket.onerror = () => emit({ status: "error", message: "The co-op relay did not answer." });
  socket.onclose = () => {
    socket = null;
    if (!closed && state.status !== "error") {
      emit({ status: "closed" });
    }
  };

  return {
    sendInput(padState) {
      if (channel && channel.readyState === "open") {
        channel.send(JSON.stringify(padState));
      }
    },
    close() {
      if (closed) return;
      stopQualitySampling();
      emit({ status: "closed" });
      closed = true;
      try {
        channel?.close();
      } catch {
        // Already closed.
      }
      try {
        connection?.close();
      } catch {
        // Already closed.
      }
      channel = null;
      connection = null;
      try {
        socket?.close();
      } catch {
        // Already closed.
      }
      socket = null;
    },
  };
}
