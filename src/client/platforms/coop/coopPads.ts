import { COOP_GAMEPAD_ID, COOP_MAX_GUESTS, type CoopPadState } from "@shared/coop";

/**
 * The pads that guests drive on the host. Each guest gets a fixed slot after
 * the host's own pad (slot 0), so the stream client sends it as controller 1,
 * 2 or 3 without any change in the protocol. One patch serves every pad.
 */
const BUTTON_COUNT = 17;
const AXIS_COUNT = 4;
const FIRST_SLOT = 1;

export interface GamepadSource {
  getGamepads?: () => (Gamepad | null)[];
}

export interface CoopPads {
  /** The pad for a slot, from 1 to 3. */
  padFor(slot: number): CoopPad | null;
  /** Puts the original `getGamepads` back. */
  dispose(): void;
}

export interface CoopPad {
  readonly slot: number;
  setState(state: CoopPadState): void;
  /** False hides the pad, e.g. when the guest disconnects. */
  setActive(active: boolean): void;
}

interface PadRecord {
  slot: number;
  pad: Gamepad;
  buttons: GamepadButton[];
  axes: number[];
  active: number;
}

function clamp(value: number): number {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

function now(): number {
  return typeof performance === "object" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function makeRecord(slot: number): PadRecord {
  const buttons = Array.from({ length: BUTTON_COUNT }, () => ({ pressed: false, touched: false, value: 0 }) as unknown as GamepadButton);
  const axes = Array.from({ length: AXIS_COUNT }, () => 0);
  const pad = {
    id: COOP_GAMEPAD_ID,
    index: slot,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes,
    buttons,
  } as unknown as Gamepad;
  return { slot, pad, buttons, axes: axes as number[], active: 1 };
}

export function createCoopPads(source: GamepadSource = navigator): CoopPads {
  const records = new Map<number, PadRecord>();
  const original = source.getGamepads;

  const read = (): (Gamepad | null)[] => {
    let pads: (Gamepad | null)[] = [];
    if (original) {
      try {
        pads = [...(original.call(source) ?? [])];
      } catch {
        // A browser that refuses the call must not break the stream.
      }
    }
    for (const record of records.values()) {
      (record.pad as { timestamp: number }).timestamp = now();
      (record.pad as { connected: boolean }).connected = record.active === 1;
      if (record.active !== 1) continue;
      while (pads.length <= record.slot) pads.push(null);
      pads[record.slot] = record.pad;
    }
    return pads;
  };

  let restore: () => void;
  try {
    Object.defineProperty(source, "getGamepads", { configurable: true, writable: true, value: read });
    restore = () => {
      try {
        Object.defineProperty(source, "getGamepads", { configurable: true, writable: true, value: original });
      } catch {
        // Nothing left to restore.
      }
    };
  } catch {
    const writable = source as { getGamepads?: () => (Gamepad | null)[] };
    writable.getGamepads = read;
    restore = () => {
      writable.getGamepads = original;
    };
  }

  return {
    padFor(slot) {
      if (!Number.isInteger(slot) || slot < FIRST_SLOT || slot >= FIRST_SLOT + COOP_MAX_GUESTS) {
        return null;
      }
      const existing = records.get(slot);
      if (existing) {
        return {
          slot,
          setState(state) {
            applyState(existing, state);
          },
          setActive(active) {
            existing.active = active ? 1 : 0;
            if (!active) applyState(existing, { b: [], a: [] });
          },
        };
      }

      const record = makeRecord(slot);
      records.set(slot, record);
      return {
        slot,
        setState(state) {
          applyState(record, state);
        },
        setActive(active) {
          record.active = active ? 1 : 0;
          if (!active) applyState(record, { b: [], a: [] });
        },
      };
    },
    dispose() {
      records.clear();
      restore();
    },
  };
}

function applyState(record: PadRecord, state: CoopPadState): void {
  const buttons = Array.isArray(state.b) ? state.b : [];
  for (let index = 0; index < BUTTON_COUNT; index += 1) {
    const button = record.buttons[index] as unknown as { pressed: boolean; touched: boolean; value: number };
    const on = buttons[index] === 1;
    button.pressed = on;
    button.touched = on;
    button.value = on ? 1 : 0;
  }
  const axes = Array.isArray(state.a) ? state.a : [];
  for (let index = 0; index < AXIS_COUNT; index += 1) {
    record.axes[index] = clamp(Number(axes[index] ?? 0));
  }
}
