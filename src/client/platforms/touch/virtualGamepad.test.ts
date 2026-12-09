import { describe, expect, it, vi } from "vitest";

import { createVirtualGamepad, VIRTUAL_GAMEPAD_ID } from "./virtualGamepad";

function realPad(id = "real pad"): Gamepad {
  return {
    id,
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  } as unknown as Gamepad;
}

function sourceWith(real: (Gamepad | null)[] = []): { getGamepads: () => (Gamepad | null)[] } {
  return { getGamepads: vi.fn(() => real) };
}

describe("virtual gamepad", () => {
  it("reports one connected standard controller", () => {
    const source = sourceWith();
    const virtual = createVirtualGamepad(source);

    const pads = source.getGamepads();

    expect(pads).toHaveLength(1);
    expect(pads[0]?.id).toBe(VIRTUAL_GAMEPAD_ID);
    expect(pads[0]?.connected).toBe(true);
    expect(pads[0]?.mapping).toBe("standard");
    expect(pads[0]?.buttons).toHaveLength(17);
    expect(pads[0]?.axes).toHaveLength(4);
    virtual.dispose();
  });

  it("steps aside when a physical controller is connected", () => {
    const physical = realPad();
    const source = sourceWith([physical]);
    const virtual = createVirtualGamepad(source);

    expect(source.getGamepads()).toEqual([physical]);
    virtual.dispose();
  });

  it("sets button presses and stick values the stream client reads", () => {
    const source = sourceWith();
    const virtual = createVirtualGamepad(source);

    virtual.setButton(0, true);
    virtual.setButton(7, true);
    virtual.setAxis(0, -0.5);
    virtual.setAxis(3, 1.5);
    virtual.setAxis(2, Number.NaN);

    const pad = source.getGamepads()[0] as Gamepad;
    expect(pad.buttons[0]).toMatchObject({ pressed: true, touched: true, value: 1 });
    expect(pad.buttons[7].value).toBe(1);
    expect(pad.axes).toEqual([-0.5, 0, 0, 1]);
    virtual.dispose();
  });

  it("ignores a slot or an axis that does not exist", () => {
    const source = sourceWith();
    const virtual = createVirtualGamepad(source);

    virtual.setButton(99, true);
    virtual.setAxis(9, 1);
    virtual.setAxis(-1, 1);

    const pad = source.getGamepads()[0] as Gamepad;
    expect(pad.axes).toEqual([0, 0, 0, 0]);
    virtual.dispose();
  });

  it("releases every control at once", () => {
    const source = sourceWith();
    const virtual = createVirtualGamepad(source);
    virtual.setButton(1, true);
    virtual.setAxis(1, 0.8);

    virtual.releaseAll();

    const pad = source.getGamepads()[0] as Gamepad;
    expect(pad.buttons.every((button) => !button.pressed && button.value === 0)).toBe(true);
    expect(pad.axes).toEqual([0, 0, 0, 0]);
    virtual.dispose();
  });

  it("hides itself when the controls are closed, without leaving buttons stuck", () => {
    const source = sourceWith();
    const virtual = createVirtualGamepad(source);
    virtual.setButton(2, true);

    virtual.setActive(false);
    expect(source.getGamepads()).toEqual([]);

    virtual.setActive(true);
    const pad = source.getGamepads()[0] as Gamepad;
    expect(pad.connected).toBe(true);
    expect(pad.buttons[2].pressed).toBe(false);
    virtual.dispose();
  });

  it("puts the original reader back on dispose", () => {
    const source = sourceWith();
    const original = source.getGamepads;
    const virtual = createVirtualGamepad(source);
    expect(source.getGamepads).not.toBe(original);

    virtual.dispose();

    expect(source.getGamepads).toBe(original);
  });
});
