import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

import type { CoopClientMessage, CoopErrorCode, CoopServerMessage } from "@shared/coop";
import { createCounter, createWindowLimiter, forwardedClientIp } from "./coopLimits";
import { CoopRooms, normalizeCoopCode, type CoopPeer } from "./coopRooms";

/**
 * A small relay for local co-op. It carries only the WebRTC handshake and the
 * room bookkeeping; the video and the controller input go between the two
 * browsers on the same network. Guests have no NVIDIA account, so this endpoint
 * does not ask for a session cookie. The limits below keep it small: a short
 * room code must not be free to guess, and one machine must not fill the relay.
 */
const ROOM_LIMIT_PER_IP = 3;
const SOCKET_LIMIT_PER_IP = 8;
const JOIN_LIMIT_PER_MINUTE = 10;
const JOIN_LIMIT_PER_HOUR = 40;
const SIGNAL_LIMIT_PER_10_SECONDS = 120;
/** A backstop for the whole service, in case many addresses try at once. */
const GLOBAL_JOINS_PER_MINUTE = 600;
const GLOBAL_SOCKETS = 1_000;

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
  const rooms = new CoopRooms({ maxRoomsPerIp: ROOM_LIMIT_PER_IP });
  const socketsPerIp = createCounter(SOCKET_LIMIT_PER_IP);
  const joinsPerMinute = createWindowLimiter({ limit: JOIN_LIMIT_PER_MINUTE, windowMs: 60_000 });
  const joinsPerHour = createWindowLimiter({ limit: JOIN_LIMIT_PER_HOUR, windowMs: 60 * 60 * 1000 });
  const joinsEverywhere = createWindowLimiter({ limit: GLOBAL_JOINS_PER_MINUTE, windowMs: 60_000 });
  const socketsEverywhere = createCounter(GLOBAL_SOCKETS);
  const signalsPerSocket = createWindowLimiter({ limit: SIGNAL_LIMIT_PER_10_SECONDS, windowMs: 10_000 });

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
    const ip = forwardedClientIp(request.headers, request.socket.remoteAddress);

    const refuse = (message: string, code: CoopErrorCode): void => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ t: "error", message, code }));
      }
      sendThenClose(socket, 4429, "Limit reached");
    };

    let held = false;
    const release = (): void => {
      if (!held) return;
      held = false;
      socketsPerIp.remove(ip);
      socketsEverywhere.remove("all");
    };

    if (!socketsPerIp.add(ip)) {
      refuse("Too many open connections from this address. Close a tab and try again.", "rate-limited");
      return;
    }
    held = true;
    if (!socketsEverywhere.add("all")) {
      release();
      refuse("The co-op service is busy. Try again in a minute.", "rate-limited");
      return;
    }

    if (!joinsPerMinute.allow(ip) || !joinsPerHour.allow(ip) || !joinsEverywhere.allow("all")) {
      release();
      refuse("Too many attempts from this address. Wait a minute and try again.", "rate-limited");
      return;
    }

    if (role !== "host" && role !== "guest") {
      release();
      socket.close(4400, "Unknown role");
      return;
    }

    const peer: CoopPeer = {
      id,
      role,
      name: cleanName(url.searchParams.get("name")),
      ip,
      send(message: CoopServerMessage) {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
      },
    };

    if (role === "host") {
      const created = rooms.createRoom(peer);
      if (!created.ok) {
        release();
        if (created.reason === "too-many") {
          refuse("This address already has three rooms open. Close one first.", "rate-limited");
          return;
        }
        refuse("No room is free right now. Try again in a moment.", "no-room");
        return;
      }
      peer.send({ t: "joined", room: created.room, selfId: id, hostId: id, role: "host", guests: [] });
      console.log(`[Co-op] Room ${created.room} opened by ${peer.name}.`);
    } else {
      const code = normalizeCoopCode(url.searchParams.get("room"));
      if (!code) {
        release();
        refuse("The code has five characters.", "bad-code");
        return;
      }
      const joined = rooms.joinGuest(code, peer);
      if (!joined.ok) {
        release();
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
        release();
        refuse("The host left the room.", "host-gone");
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
        if (!signalsPerSocket.allow(id)) {
          release();
          refuse("Too many messages from this tab.", "rate-limited");
          return;
        }
        rooms.route(id, message.to, message.data);
      } else if (message.t === "leave") {
        rooms.leave(id);
        socket.close(1000, "Left");
      }
    });

    socket.once("close", () => {
      rooms.leave(id);
      release();
    });
  });

  // A room lives in memory only; remove the idle ones so the map stays small.
  const sweepTimer = setInterval(() => rooms.sweep(), 10 * 60 * 1000);
  sweepTimer.unref?.();
}
