import { describe, expect, it, vi } from "vitest";

import { COOP_GAMEPAD_ID } from "@shared/coop";
import { createCoopPads, type GamepadSource } from "./coopPads";

function hostPad(): Gamepad {
  return {
    id: "host pad",
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  } as unknown as Gamepad;
}

function sourceWith(pads: (Gamepad | null)[]): GamepadSource & { getGamepads: () => (Gamepad | null)[] } {
  return { getGamepads: vi.fn(() => pads) };
}

describe("co-op pads", () => {
  it("puts a guest pad after the host's own pad", () => {
    const source = sourceWith([hostPad()]);
    const pads = createCoopPads(source);

    pads.padFor(1)?.setState({ b: [], a: [] });
    const read = source.getGamepads();

    expect(read[0]?.id).toBe("host pad");
    expect(read[1]?.id).toBe(COOP_GAMEPAD_ID);
    expect(read[1]?.index).toBe(1);
    pads.dispose();
  });

  it("keeps the slot empty when slot 0 is free", () => {
    const source = sourceWith([]);
    const pads = createCoopPads(source);

    pads.padFor(2)?.setState({ b: [], a: [] });
    const read = source.getGamepads();

    expect(read).toHaveLength(3);
    expect(read[0]).toBeNull();
    expect(read[1]).toBeNull();
    expect(read[2]?.id).toBe(COOP_GAMEPAD_ID);
    pads.dispose();
  });

  it("writes the buttons and axes of the guest state", () => {
    const source = sourceWith([hostPad()]);
    const pads = createCoopPads(source);

    pads.padFor(1)?.setState({
      b: [1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      a: [-0.5, 0, 1.5, Number.NaN],
    });

    const pad = source.getGamepads()[1] as Gamepad;
    expect(pad.buttons[0]).toMatchObject({ pressed: true, touched: true, value: 1 });
    expect(pad.buttons[1].pressed).toBe(false);
    expect(pad.buttons[2].pressed).toBe(true);
    expect(pad.buttons[6].pressed).toBe(true);
    expect(pad.axes).toEqual([-0.5, 0, 1, 0]);
    pads.dispose();
  });

  it("hides a pad and clears its controls when the guest leaves", () => {
    const source = sourceWith([hostPad()]);
    const pads = createCoopPads(source);
    const pad = pads.padFor(1);
    pad?.setState({ b: [1], a: [1, 0, 0, 0] });

    pad?.setActive(false);

    const read = source.getGamepads();
    expect(read).toHaveLength(1);
    expect(read[1]).toBeUndefined();
    expect((read[0] as Gamepad).axes).toEqual([0, 0, 0, 0]);
    pads.dispose();
  });

  it("rejects a slot outside the guest range", () => {
    const pads = createCoopPads(sourceWith([]));

    expect(pads.padFor(0)).toBeNull();
    expect(pads.padFor(4)).toBeNull();
    expect(pads.padFor(1.5)).toBeNull();
    pads.dispose();
  });

  it("puts the original reader back on dispose", () => {
    const source = sourceWith([]);
    const original = source.getGamepads;
    const pads = createCoopPads(source);
    expect(source.getGamepads).not.toBe(original);

    pads.dispose();

    expect(source.getGamepads).toBe(original);
  });
});
