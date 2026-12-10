import type { Server as HttpServer, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";

import type { IceCandidatePayload, KeyframeRequest, SendAnswerRequest, SignalingConnectRequest } from "@shared/gfn";
import { GfnSignalingClient } from "./gfn/signaling";
import { getExistingSession } from "./sessionStore";

type ClientMessage =
  | { type: "connect"; payload: SignalingConnectRequest }
  | { type: "answer"; payload: SendAnswerRequest }
  | { type: "ice"; payload: IceCandidatePayload }
  | { type: "keyframe"; payload: KeyframeRequest }
  | { type: "disconnect" };

function originAllowed(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return process.env.NODE_ENV !== "production";
  // Render publishes the public origin itself, so a blueprint deployment needs no manual value.
  const configuredOrigin = process.env.OPENNOW_ORIGIN ?? process.env.RENDER_EXTERNAL_URL;
  if (configuredOrigin) return origin === configuredOrigin;
  const host = request.headers.host;
  return origin === `http://${host}` || origin === `https://${host}`;
}

export function attachSignalingBridge(server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  server.on("upgrade", (request, socket: Duplex, head) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    // Another bridge owns the other paths; only destroy a request we reject.
    if (url.pathname !== "/api/signaling") return;
    if (!originAllowed(request)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });

  wss.on("connection", (socket: WebSocket, request) => {
    void (async () => {
    // The session may live in a remote store now, so resolving it is async.
    const browserSession = await getExistingSession(request as never);
    if (!browserSession) {
      socket.close(4401, "Authentication required");
      return;
    }

    let signaling: GfnSignalingClient | null = null;
    let unsubscribe: (() => void) | null = null;
    const send = (payload: unknown) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
    };

    socket.on("message", (raw) => {
      void (async () => {
        const message = JSON.parse(raw.toString("utf8")) as ClientMessage;
        if (message.type === "connect") {
          const input = message.payload;
          if (!browserSession.ownsActiveSession(input.sessionId)) {
            throw new Error("Stream ownership check failed.");
          }
          signaling?.disconnect();
          unsubscribe?.();
          signaling = new GfnSignalingClient(input.signalingServer, input.sessionId, input.signalingUrl);
          unsubscribe = signaling.onEvent((event) => send({ type: "event", payload: event }));
          await signaling.connect();
        } else if (message.type === "answer") {
          await signaling?.sendAnswer(message.payload);
        } else if (message.type === "ice") {
          await signaling?.sendIceCandidate(message.payload);
        } else if (message.type === "keyframe") {
          await signaling?.requestKeyframe(message.payload);
        } else if (message.type === "disconnect") {
          signaling?.disconnect();
        }
      })().catch((error) => send({ type: "event", payload: { type: "error", message: error instanceof Error ? error.message : String(error) } }));
    });

    socket.on("close", () => {
      unsubscribe?.();
      signaling?.disconnect();
    });
    })().catch((error: unknown) => {
      console.warn("[Signaling] Session lookup failed for a new socket.", error);
      socket.close(1011, "Session lookup failed");
    });
  });
}
