import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

import type { CoopClientMessage, CoopServerMessage } from "@shared/coop";
import { CoopRooms, normalizeCoopCode, type CoopPeer } from "./coopRooms";

/**
 * A small relay for local co-op. It carries only the WebRTC handshake and the
 * room bookkeeping; the video and the controller input go between the two
 * browsers on the same network. Guests have no NVIDIA account, so this endpoint
 * does not ask for a session cookie.
 */
function originAllowed(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return process.env.NODE_ENV !== "production";
  const configuredOrigin = process.env.OPENNOW_ORIGIN ?? process.env.RENDER_EXTERNAL_URL;
  if (configuredOrigin) return origin === configuredOrigin;
  const host = request.headers.host;
  return origin === `http://${host}` || origin === `https://${host}`;
}

/** Sends the reason before the close frame, so the page can show it. */
function sendThenClose(socket: WebSocket, code: number, reason: string): void {
  setTimeout(() => socket.close(code, reason), 150);
}

function cleanName(raw: string | null): string {
  const name = (raw ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  return name.length > 0 ? name : "Player";
}

export function attachCoopBridge(server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  const rooms = new CoopRooms();

  server.on("upgrade", (request, socket: Duplex, head) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (url.pathname !== "/api/coop") return;
    if (!originAllowed(request)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });

  wss.on("connection", (socket: WebSocket, request: IncomingMessage) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    const role = url.searchParams.get("role");
    const id = randomUUID();

    if (role !== "host" && role !== "guest") {
      socket.close(4400, "Unknown role");
      return;
    }

    const peer: CoopPeer = {
      id,
      role,
      name: cleanName(url.searchParams.get("name")),
      send(message: CoopServerMessage) {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
      },
    };

    if (role === "host") {
      const created = rooms.createRoom(peer);
      if (!created.ok) {
        peer.send({ t: "error", message: "No room is free right now. Try again in a moment.", code: "no-room" });
        sendThenClose(socket, 4503, "No room available");
        return;
      }
      peer.send({ t: "joined", room: created.room, selfId: id, hostId: id, role: "host", guests: [] });
      console.log(`[Co-op] Room ${created.room} opened by ${peer.name}.`);
    } else {
      const code = normalizeCoopCode(url.searchParams.get("room"));
      if (!code) {
        peer.send({ t: "error", message: "The code has five characters.", code: "bad-code" });
        sendThenClose(socket, 4400, "Bad code");
        return;
      }
      const joined = rooms.joinGuest(code, peer);
      if (!joined.ok) {
        peer.send({
          t: "error",
          message: joined.reason === "full"
            ? "This room is full: the host and three guests."
            : "No active room with that code. Ask the host for the code again.",
          code: joined.reason === "full" ? "room-full" : "room-not-found",
        });
        sendThenClose(socket, 4404, "Cannot join");
        return;
      }
      const hostId = rooms.hostIdOf(joined.room);
      if (!hostId) {
        peer.send({ t: "error", message: "The host left the room.", code: "host-gone" });
        sendThenClose(socket, 4404, "Host gone");
        return;
      }
      peer.send({
        t: "joined",
        room: joined.room,
        selfId: id,
        hostId,
        role: "guest",
        guests: rooms.guestsOf(joined.room),
      });
      console.log(`[Co-op] Guest ${peer.name} joined room ${joined.room}.`);
    }

    socket.on("message", (raw) => {
      let message: CoopClientMessage;
      try {
        message = JSON.parse(raw.toString("utf8")) as CoopClientMessage;
      } catch {
        return;
      }
      if (message.t === "signal" && typeof message.to === "string" && message.data) {
        rooms.route(id, message.to, message.data);
      } else if (message.t === "leave") {
        rooms.leave(id);
        socket.close(1000, "Left");
      }
    });

    socket.on("close", () => {
      rooms.leave(id);
    });
  });

  // A room lives in memory only; remove the idle ones so the map stays small.
  const sweepTimer = setInterval(() => rooms.sweep(), 10 * 60 * 1000);
  sweepTimer.unref?.();
}
