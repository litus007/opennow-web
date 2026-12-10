import { describe, expect, it } from "vitest";

import type { CoopServerMessage } from "@shared/coop";
import { CoopRooms, generateCoopCode, normalizeCoopCode, type CoopPeer } from "./coopRooms";

function peer(id: string, role: "host" | "guest" = "guest", name = id): CoopPeer & { sent: CoopServerMessage[] } {
  const sent: CoopServerMessage[] = [];
  return {
    id,
    role,
    name,
    sent,
    send(message) {
      sent.push(message);
    },
  };
}

function fixedCode(code: string): () => string {
  return () => code;
}

describe("coop rooms", () => {
  it("opens a room with a readable five-character code", () => {
    const rooms = new CoopRooms();
    const host = peer("host", "host");
    const result = rooms.createRoom(host);

    expect(result).toEqual({ ok: true, room: expect.stringMatching(/^[A-Z2-9]{5}$/) });
    expect(rooms.roomCount).toBe(1);
    expect(rooms.roomOf("host")).toBe(result.ok ? result.room : null);
  });

  it("generates codes without look-alike characters", () => {
    for (let index = 0; index < 200; index += 1) {
      const code = generateCoopCode();
      expect(code).toHaveLength(5);
      expect(code).not.toMatch(/[IO01]/);
      expect(normalizeCoopCode(code)).toBe(code);
    }
  });

  it("lets a guest join and tells the host", () => {
    const rooms = new CoopRooms({ newCode: fixedCode("ABCDE") });
    const host = peer("host", "host");
    rooms.createRoom(host);
    const guest = peer("guest", "guest", "Ada");

    const joined = rooms.joinGuest("abcde", guest);

    expect(joined).toEqual({ ok: true, room: "ABCDE" });
    expect(host.sent).toEqual([{ t: "peer-join", peer: { id: "guest", name: "Ada" } }]);
    expect(rooms.guestsOf("ABCDE")).toEqual([{ id: "guest", name: "Ada" }]);
  });

  it("refuses a room that does not exist and a code of the wrong shape", () => {
    const rooms = new CoopRooms();

    expect(rooms.joinGuest("ZZZZZ", peer("g1"))).toEqual({ ok: false, reason: "not-found" });
    expect(rooms.joinGuest("ABC", peer("g2"))).toEqual({ ok: false, reason: "invalid" });
    expect(rooms.joinGuest("ABCD0", peer("g3"))).toEqual({ ok: false, reason: "invalid" });
  });

  it("stops at the host and three guests", () => {
    const rooms = new CoopRooms({ newCode: fixedCode("ABCDE") });
    rooms.createRoom(peer("host", "host"));
    for (const id of ["g1", "g2", "g3"]) {
      expect(rooms.joinGuest("ABCDE", peer(id)).ok).toBe(true);
    }

    expect(rooms.joinGuest("ABCDE", peer("g4"))).toEqual({ ok: false, reason: "full" });
  });

  it("routes a signal only inside the same room", () => {
    const rooms = new CoopRooms({ newCode: fixedCode("ABCDE") });
    const host = peer("host", "host");
    const guest = peer("guest", "guest");
    rooms.createRoom(host);
    rooms.joinGuest("ABCDE", guest);
    const stranger = peer("stranger");

    const offer = { kind: "offer" as const, sdp: "v=0" };
    expect(rooms.route("host", "guest", offer)).toBe(true);
    expect(guest.sent.at(-1)).toEqual({ t: "signal", from: "host", data: offer });

    const answer = { kind: "answer" as const, sdp: "v=1" };
    expect(rooms.route("guest", "host", answer)).toBe(true);
    expect(host.sent.at(-1)).toEqual({ t: "signal", from: "guest", data: answer });

    expect(rooms.route("guest", "stranger", offer)).toBe(false);
  });

  it("tells the host when a guest leaves", () => {
    const rooms = new CoopRooms({ newCode: fixedCode("ABCDE") });
    const host = peer("host", "host");
    const guest = peer("guest", "guest");
    rooms.createRoom(host);
    rooms.joinGuest("ABCDE", guest);
    host.sent.length = 0;

    rooms.leave("guest");

    expect(host.sent).toEqual([{ t: "peer-leave", peerId: "guest" }]);
    expect(rooms.roomOf("guest")).toBeNull();
  });

  it("closes the room when the host leaves", () => {
    const rooms = new CoopRooms({ newCode: fixedCode("ABCDE") });
    const host = peer("host", "host");
    const guest = peer("guest", "guest");
    rooms.createRoom(host);
    rooms.joinGuest("ABCDE", guest);
    guest.sent.length = 0;

    rooms.leave("host");

    expect(guest.sent).toEqual([{ t: "room-closed" }]);
    expect(rooms.roomCount).toBe(0);
    expect(rooms.roomOf("guest")).toBeNull();
  });

  it("caps the rooms one address can open", () => {
    const rooms = new CoopRooms({ maxRoomsPerIp: 2 });
    const first = peer("h1", "host");
    const second = peer("h2", "host");
    const third = peer("h3", "host");
    for (const host of [first, second, third]) host.ip = "203.0.113.9";

    expect(rooms.createRoom(first).ok).toBe(true);
    expect(rooms.createRoom(second).ok).toBe(true);
    expect(rooms.createRoom(third)).toEqual({ ok: false, reason: "too-many" });

    const other = peer("h4", "host");
    other.ip = "198.51.100.4";
    expect(rooms.createRoom(other).ok).toBe(true);
  });

  it("does not count the address of a guest as a host limit", () => {
    const rooms = new CoopRooms({ newCode: fixedCode("ABCDE"), maxRoomsPerIp: 1 });
    const host = peer("host", "host");
    host.ip = "203.0.113.9";
    rooms.createRoom(host);
    const guest = peer("guest");
    guest.ip = "203.0.113.9";

    expect(rooms.joinGuest("ABCDE", guest).ok).toBe(true);
  });

  it("drops a room that outlived the stream", () => {
    let now = 1_000;
    const rooms = new CoopRooms({ newCode: fixedCode("ABCDE"), now: () => now, ttlMs: 5_000 });
    const host = peer("host", "host");
    const guest = peer("guest", "guest");
    rooms.createRoom(host);
    rooms.joinGuest("ABCDE", guest);
    guest.sent.length = 0;

    now += 6_000;
    rooms.sweep();

    expect(rooms.roomCount).toBe(0);
    expect(guest.sent).toEqual([{ t: "room-closed" }]);
  });
});
