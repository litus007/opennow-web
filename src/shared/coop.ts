/**
 * Messages for local co-op: one device runs the NVIDIA session (the host) and
 * other devices on the same network (the guests) get its screen and send a
 * controller back. Only these small messages cross the server; the video and
 * the controller input travel directly between the two browsers.
 */
export type CoopRole = "host" | "guest";

export interface CoopGuestInfo {
  id: string;
  name: string;
}

export type CoopSignalData =
  | { kind: "offer"; sdp: string }
  | { kind: "answer"; sdp: string }
  | { kind: "ice"; candidate: RTCIceCandidateInit | null };

export type CoopClientMessage =
  | { t: "join"; room?: string; name?: string }
  | { t: "signal"; to: string; data: CoopSignalData }
  | { t: "leave" };

/** Why a join failed; the page turns it into its own language. */
export type CoopErrorCode =
  | "room-not-found"
  | "room-full"
  | "bad-code"
  | "no-room"
  | "host-gone"
  | "rate-limited";

export type CoopServerMessage =
  | { t: "joined"; room: string; selfId: string; hostId: string; role: CoopRole; guests: CoopGuestInfo[] }
  | { t: "peer-join"; peer: CoopGuestInfo }
  | { t: "peer-leave"; peerId: string }
  | { t: "room-closed" }
  | { t: "signal"; from: string; data: CoopSignalData }
  | { t: "error"; message: string; code?: CoopErrorCode };

/** Standard-mapping slots of the pads a guest drives on the host. Slot 0 is the host's own pad. */
export const COOP_MAX_GUESTS = 3;

/** The virtual pads a guest drives carry this id, so other layers can tell them apart. */
export const COOP_GAMEPAD_ID = "Litsnow co-op pad (standard mapping)";

/** How often a guest sends its controller state, in milliseconds. */
export const COOP_INPUT_INTERVAL_MS = 40;

/** Compact controller state sent over the data channel. */
export interface CoopPadState {
  /** 17 standard buttons, pressed flags. */
  b: number[];
  /** 4 standard axes. */
  a: number[];
}
