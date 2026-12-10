import { describe, expect, it } from "vitest";

import { COOP_GAMEPAD_ID } from "@shared/coop";
import { findPhysicalPad, readPadState } from "./guestInput";

function pad(id: string, overrides: Partial<Gamepad> = {}): Gamepad {
  return {
    id,
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    ...overrides,
  } as unknown as Gamepad;
}

describe("guest controller input", () => {
  it("finds the connected controller and skips a co-op pad", () => {
    const source = {
      getGamepads: () => [null, pad(COOP_GAMEPAD_ID), pad("Xbox Wireless Controller")],
    };

    expect(findPhysicalPad(source)?.id).toBe("Xbox Wireless Controller");
  });

  it("returns null when only a co-op pad is listed", () => {
    expect(findPhysicalPad({ getGamepads: () => [pad(COOP_GAMEPAD_ID)] })).toBeNull();
    expect(findPhysicalPad({ getGamepads: () => [] })).toBeNull();
    expect(findPhysicalPad({})).toBeNull();
  });

  it("turns the buttons and the sticks into the wire shape", () => {
    const controller = pad("pad");
    (controller.buttons[0] as { pressed: boolean }).pressed = true;
    (controller.buttons[7] as { value: number }).value = 0.9;
    controller.axes[0] = -0.5;
    controller.axes[2] = 1.7;

    const state = readPadState(controller);

    expect(state.b).toHaveLength(17);
    expect(state.b[0]).toBe(1);
    expect(state.b[1]).toBe(0);
    expect(state.b[7]).toBe(1);
    expect(state.a).toEqual([-0.5, 0, 1, 0]);
  });

  it("keeps a short controller safe", () => {
    const short = pad("short", { buttons: [], axes: [] });

    const state = readPadState(short);

    expect(state.b.every((value) => value === 0)).toBe(true);
    expect(state.a).toEqual([0, 0, 0, 0]);
  });
});
