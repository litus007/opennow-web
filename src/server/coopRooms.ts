import type { CoopGuestInfo, CoopRole, CoopServerMessage, CoopSignalData } from "@shared/coop";

/** One socket on the co-op relay. A test can pass a fake with the same shape. */
export interface CoopPeer {
  id: string;
  role: CoopRole;
  name: string;
  /** Address of the visitor, so one machine cannot open every room. */
  ip?: string;
  send(message: CoopServerMessage): void;
}

interface Room {
  code: string;
  host: CoopPeer;
  guests: CoopPeer[];
  createdAt: number;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 5;
const DEFAULT_MAX_GUESTS = 3;
const DEFAULT_TTL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_MAX_ROOMS = 500;
const DEFAULT_MAX_ROOMS_PER_IP = 3;

export function normalizeCoopCode(raw: string | null | undefined): string | null {
  const code = (raw ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== CODE_LENGTH) return null;
  for (const char of code) {
    if (!CODE_ALPHABET.includes(char)) return null;
  }
  return code;
}

/** A code with no look-alike characters, so a user can read it from a screen. */
export function generateCoopCode(random: () => number = Math.random): string {
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    const pick = Math.floor(random() * CODE_ALPHABET.length);
    code += CODE_ALPHABET[Math.min(CODE_ALPHABET.length - 1, Math.max(0, pick))];
  }
  return code;
}

export type CoopJoinResult =
  | { ok: true; room: string }
  | { ok: false; reason: "not-found" | "full" | "invalid" | "unavailable" | "too-many" };

export interface CoopRoomsOptions {
  newCode?: () => string;
  now?: () => number;
  maxGuests?: number;
  ttlMs?: number;
  maxRooms?: number;
  maxRoomsPerIp?: number;
}

/**
 * Rooms live in this process only: a co-op game is short and a restart ends
 * the stream anyway, so there is nothing to persist.
 */
export class CoopRooms {
  private readonly rooms = new Map<string, Room>();
  private readonly peerRoom = new Map<string, string>();
  private readonly newCode: () => string;
  private readonly now: () => number;
  private readonly maxGuests: number;
  private readonly ttlMs: number;
  private readonly maxRooms: number;
  private readonly maxRoomsPerIp: number;

  constructor(options: CoopRoomsOptions = {}) {
    this.newCode = options.newCode ?? (() => generateCoopCode());
    this.now = options.now ?? (() => Date.now());
    this.maxGuests = options.maxGuests ?? DEFAULT_MAX_GUESTS;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxRooms = options.maxRooms ?? DEFAULT_MAX_ROOMS;
    this.maxRoomsPerIp = options.maxRoomsPerIp ?? DEFAULT_MAX_ROOMS_PER_IP;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  createRoom(host: CoopPeer): CoopJoinResult {
    this.sweep();
    if (this.rooms.size >= this.maxRooms) return { ok: false, reason: "unavailable" };
    const ip = host.ip?.trim();
    if (ip) {
      let sameAddress = 0;
      for (const room of this.rooms.values()) {
        if (room.host.ip === ip) sameAddress += 1;
      }
      if (sameAddress >= this.maxRoomsPerIp) return { ok: false, reason: "too-many" };
    }
    let code = this.newCode();
    let attempts = 0;
    while (this.rooms.has(code) && attempts < 20) {
      code = this.newCode();
      attempts += 1;
    }
    if (this.rooms.has(code)) return { ok: false, reason: "unavailable" };

    this.rooms.set(code, { code, host, guests: [], createdAt: this.now() });
    this.peerRoom.set(host.id, code);
    return { ok: true, room: code };
  }

  joinGuest(code: string, guest: CoopPeer): CoopJoinResult {
    this.sweep();
    const normalized = normalizeCoopCode(code);
    if (!normalized) return { ok: false, reason: "invalid" };
    const room = this.rooms.get(normalized);
    if (!room) return { ok: false, reason: "not-found" };
    if (room.guests.length >= this.maxGuests) return { ok: false, reason: "full" };

    room.guests.push(guest);
    this.peerRoom.set(guest.id, room.code);
    // The host opens one peer connection per guest.
    room.host.send({ t: "peer-join", peer: { id: guest.id, name: guest.name } });
    return { ok: true, room: room.code };
  }

  /** The room this socket is in, or null. */
  roomOf(peerId: string): string | null {
    return this.peerRoom.get(peerId) ?? null;
  }

  guestsOf(roomCode: string): CoopGuestInfo[] {
    const room = this.rooms.get(roomCode);
    return room ? room.guests.map((guest) => ({ id: guest.id, name: guest.name })) : [];
  }

  hostIdOf(roomCode: string): string | null {
    return this.rooms.get(roomCode)?.host.id ?? null;
  }

  /** Sends one signal to another socket of the same room. */
  route(fromId: string, toId: string, data: CoopSignalData): boolean {
    const code = this.peerRoom.get(fromId);
    if (!code) return false;
    const room = this.rooms.get(code);
    if (!room) return false;
    const target = room.host.id === toId ? room.host : room.guests.find((guest) => guest.id === toId);
    if (!target) return false;
    target.send({ t: "signal", from: fromId, data });
    return true;
  }

  /** Removes a socket and tells the rest of the room. */
  leave(peerId: string): void {
    const code = this.peerRoom.get(peerId);
    if (!code) return;
    this.peerRoom.delete(peerId);
    const room = this.rooms.get(code);
    if (!room) return;

    if (room.host.id === peerId) {
      this.rooms.delete(code);
      for (const guest of room.guests) {
        this.peerRoom.delete(guest.id);
        guest.send({ t: "room-closed" });
      }
      return;
    }

    room.guests = room.guests.filter((guest) => guest.id !== peerId);
    room.host.send({ t: "peer-leave", peerId });
    for (const guest of room.guests) guest.send({ t: "peer-leave", peerId });
  }

  /** Drops rooms that outlived the stream or lost their host. */
  sweep(): void {
    const now = this.now();
    for (const [code, room] of this.rooms) {
      if (now - room.createdAt <= this.ttlMs) continue;
      this.rooms.delete(code);
      this.peerRoom.delete(room.host.id);
      for (const guest of room.guests) {
        this.peerRoom.delete(guest.id);
        guest.send({ t: "room-closed" });
      }
    }
  }
}
