import { COOP_GAMEPAD_ID, type CoopPadState } from "@shared/coop";

/** What the guest needs from `navigator`, so a test can pass its own. */
export interface GamepadSource {
  getGamepads?: () => (Gamepad | null)[];
}

const BUTTON_COUNT = 17;
const AXIS_COUNT = 4;

function clamp(value: number): number {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

/** The first real controller of the guest. The co-op pads are not one. */
export function findPhysicalPad(source: GamepadSource = navigator): Gamepad | null {
  let pads: (Gamepad | null)[] = [];
  try {
    pads = source.getGamepads?.() ?? [];
  } catch {
    return null;
  }
  for (const pad of pads) {
    if (!pad || !pad.connected) continue;
    if (pad.id === COOP_GAMEPAD_ID) continue;
    return pad;
  }
  return null;
}

/** A standard controller, in the compact shape the data channel carries. */
export function readPadState(pad: Gamepad): CoopPadState {
  const b = Array.from({ length: BUTTON_COUNT }, (_, index) => {
    const button = pad.buttons[index];
    if (!button) return 0;
    return button.pressed || button.value > 0.5 ? 1 : 0;
  });
  const a = Array.from({ length: AXIS_COUNT }, (_, index) => clamp(pad.axes[index] ?? 0));
  return { b, a };
}
