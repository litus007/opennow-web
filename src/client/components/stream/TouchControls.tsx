import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { X } from "lucide-react";

import { createVirtualGamepad, type GamepadSink } from "../../platforms/touch/virtualGamepad";
import { useTranslation } from "../../i18n";

/** How far the thumb must travel for a full stick deflection, in CSS pixels. */
const STICK_TRAVEL = 52;

interface TouchControlsProps {
  /** Hides the layer for this session; the caller shows a small button again. */
  onClose?: () => void;
  /**
   * Where the touches go. Without it the layer drives the page's own virtual
   * pad; a co-op guest passes a sink that sends the state to the host instead.
   */
  sink?: GamepadSink;
}

/**
 * On-screen gamepad for a phone or a tablet. It drives the page's virtual
 * standard gamepad, so the stream client sends it like a physical controller.
 */
export function TouchControls({ onClose, sink }: TouchControlsProps) {
  const { t } = useTranslation();
  const padRef = useRef<GamepadSink | null>(null);

  useEffect(() => {
    if (sink) {
      padRef.current = sink;
      return undefined;
    }
    const pad = createVirtualGamepad();
    padRef.current = pad;
    return () => {
      padRef.current = null;
      pad.dispose();
    };
  }, [sink]);

  return (
    <div className="sv-touch" role="group" aria-label="Touch controls">
      <div className="sv-touch-shoulders">
        <div>
          <TouchButton padRef={padRef} slot={4} label="LB" />
          <TouchButton padRef={padRef} slot={6} label="LT" />
        </div>
        <div>
          <TouchButton padRef={padRef} slot={7} label="RT" />
          <TouchButton padRef={padRef} slot={5} label="RB" />
        </div>
      </div>

      <div className="sv-touch-center">
        <TouchButton padRef={padRef} slot={8} label="Back" />
        <TouchButton padRef={padRef} slot={9} label="Start" />
      </div>

      <TouchStick padRef={padRef} side="left" label="Move" />
      <TouchStick padRef={padRef} side="right" label="Look" />

      <div className="sv-touch-face">
        <TouchButton padRef={padRef} slot={3} label="Y" className="sv-touch-face--y" />
        <TouchButton padRef={padRef} slot={2} label="X" className="sv-touch-face--x" />
        <TouchButton padRef={padRef} slot={1} label="B" className="sv-touch-face--b" />
        <TouchButton padRef={padRef} slot={0} label="A" className="sv-touch-face--a" />
      </div>

      {onClose && (
        <button
          type="button"
          className="sv-touch-close"
          onClick={onClose}
          aria-label={t("stream.touch.hide")}
        >
          <X size={16} />
        </button>
      )}

      <div className="sv-touch-rotate" role="status">
        {t("stream.touch.rotate")}
      </div>
    </div>
  );
}

interface TouchButtonProps {
  padRef: RefObject<GamepadSink | null>;
  /** Standard gamepad slot, e.g. 0 for A. */
  slot: number;
  label: string;
  className?: string;
}

function TouchButton({ padRef, slot, label, className }: TouchButtonProps) {
  const hold = (pressed: boolean): void => {
    padRef.current?.setButton(slot, pressed);
  };

  return (
    <button
      type="button"
      className={["sv-touch-button", className].filter(Boolean).join(" ")}
      aria-label={label}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        hold(true);
      }}
      onPointerUp={() => hold(false)}
      onPointerCancel={() => hold(false)}
      onLostPointerCapture={() => hold(false)}
      onContextMenu={(event) => event.preventDefault()}
    >
      {label}
    </button>
  );
}

interface TouchStickProps {
  padRef: RefObject<GamepadSink | null>;
  side: "left" | "right";
  label: string;
}

/** A fixed thumb stick; the left one moves, the right one looks. */
function TouchStick({ padRef, side, label }: TouchStickProps) {
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const centre = useRef<{ x: number; y: number } | null>(null);
  const activePointer = useRef<number | null>(null);
  const axisX = side === "left" ? 0 : 2;
  const axisY = side === "left" ? 1 : 3;

  const follow = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const base = centre.current;
    if (!base) return;
    const dx = event.clientX - base.x;
    const dy = event.clientY - base.y;
    const distance = Math.hypot(dx, dy);
    const scale = distance > STICK_TRAVEL ? STICK_TRAVEL / distance : 1;
    setKnob({ x: dx * scale, y: dy * scale });
    padRef.current?.setAxis(axisX, (dx * scale) / STICK_TRAVEL);
    padRef.current?.setAxis(axisY, (dy * scale) / STICK_TRAVEL);
  };

  const release = (): void => {
    activePointer.current = null;
    centre.current = null;
    setKnob({ x: 0, y: 0 });
    padRef.current?.setAxis(axisX, 0);
    padRef.current?.setAxis(axisY, 0);
  };

  return (
    <div
      className={`sv-touch-stick sv-touch-stick--${side}`}
      role="application"
      aria-label={label}
      onPointerDown={(event) => {
        if (activePointer.current !== null) return;
        activePointer.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.getBoundingClientRect();
        centre.current = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        follow(event);
      }}
      onPointerMove={(event) => {
        if (event.pointerId === activePointer.current) follow(event);
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
    >
      <span
        className="sv-touch-knob"
        style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }}
      />
      <span className="sv-touch-stick-label">{label}</span>
    </div>
  );
}
