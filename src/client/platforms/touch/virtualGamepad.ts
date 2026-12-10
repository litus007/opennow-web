/**
 * A standard-mapping gamepad that lives in the page, so a phone or a tablet can
 * play without a physical controller. The stream client already reads
 * `navigator.getGamepads()`, so a game sees a real controller instead of taps
 * on the video, and nothing changes in the protocol or on the server.
 *
 * Slot numbers and axis order are the ones the standard mapping defines, the
 * same the stream client already reads: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT,
 * 7 RT, 8 Back, 9 Start, 10 L3, 11 R3, 12-15 D-pad, 16 guide; axes 0-1 left
 * stick, 2-3 right stick.
 */
import { COOP_GAMEPAD_ID } from "@shared/coop";

export const VIRTUAL_GAMEPAD_ID = "Litsnow touch pad (standard mapping)";

/** What a touch layer needs from a pad: it works with the local pad or a remote one. */
export interface GamepadSink {
  setButton(index: number, pressed: boolean): void;
  setAxis(index: number, value: number): void;
}

const BUTTON_COUNT = 17;
const AXIS_COUNT = 4;
/** Trigger slots carry a value, not just a press. */
const TRIGGER_BUTTONS = new Set([6, 7]);

/** The part of `navigator` this module needs, so a test can pass its own. */
export interface GamepadSource {
  getGamepads?: () => (Gamepad | null)[];
}

export interface VirtualGamepad extends GamepadSink {
  readonly pad: Gamepad;
  /** False hides the pad from the page, e.g. while the controls are closed. */
  setActive(active: boolean): void;
  /** Trigger slots take a value from 0 to 1; a stick axis takes -1 to 1. */
  setAxis(index: number, value: number): void;
  releaseAll(): void;
  /** Puts the original `getGamepads` back. */
  dispose(): void;
}

function now(): number {
  return typeof performance === "object" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function clamp(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

function makeButton(): GamepadButton {
  return { pressed: false, touched: false, value: 0 } as unknown as GamepadButton;
}

export function createVirtualGamepad(source: GamepadSource = navigator): VirtualGamepad {
  const buttons = Array.from({ length: BUTTON_COUNT }, makeButton);
  const axes = Array.from({ length: AXIS_COUNT }, () => 0);
  let active = true;

  const pad = {
    id: VIRTUAL_GAMEPAD_ID,
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes,
    buttons,
  } as unknown as Gamepad;

  const original = source.getGamepads;

  const read = (): (Gamepad | null)[] => {
    (pad as { timestamp: number }).timestamp = now();
    let real: (Gamepad | null)[] = [];
    if (original) {
      try {
        real = original.call(source) ?? [];
      } catch {
        // A browser that refuses the call must not break the stream.
      }
    }
    // A physical controller always wins; the touch layer hides itself then. A
    // pad that a co-op guest drives is not a physical one.
    if (real.some((candidate) => candidate && candidate.connected && candidate.id !== COOP_GAMEPAD_ID)) {
      return real;
    }
    return active ? [pad] : [];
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

  const releaseAll = (): void => {
    for (const button of buttons) {
      const mutable = button as { pressed: boolean; touched: boolean; value: number };
      mutable.pressed = false;
      mutable.touched = false;
      mutable.value = 0;
    }
    for (let index = 0; index < axes.length; index += 1) axes[index] = 0;
  };

  return {
    pad,
    setActive(next) {
      active = next;
      (pad as { connected: boolean }).connected = next;
      if (!next) releaseAll();
    },
    setButton(index, pressed) {
      const button = buttons[index] as { pressed: boolean; touched: boolean; value: number } | undefined;
      if (!button) return;
      const on = pressed === true;
      button.pressed = on;
      button.touched = on;
      button.value = on ? 1 : 0;
      // Triggers read a value; a press is all a touch button can give.
      if (TRIGGER_BUTTONS.has(index)) button.value = on ? 1 : 0;
    },
    setAxis(index, value) {
      if (!Number.isInteger(index) || index < 0 || index >= AXIS_COUNT) return;
      axes[index] = Number.isFinite(value) ? clamp(value) : 0;
    },
    releaseAll,
    dispose() {
      releaseAll();
      active = false;
      (pad as { connected: boolean }).connected = false;
      restore();
    },
  };
}
