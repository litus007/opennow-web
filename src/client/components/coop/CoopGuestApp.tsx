import { useEffect, useRef, useState } from "react";
import { Gamepad2, LogOut, Maximize, Minimize } from "lucide-react";

import { COOP_INPUT_INTERVAL_MS, type CoopPadState } from "@shared/coop";
import { startCoopGuest, type CoopGuestState } from "../../platforms/coop/coopGuest";
import type { CoopQuality } from "../../platforms/coop/coopQuality";
import { findPhysicalPad, readPadState } from "../../platforms/coop/guestInput";
import type { GamepadSink } from "../../platforms/touch/virtualGamepad";
import { TouchControls } from "../stream/TouchControls";
import { useTranslation } from "../../i18n";
import { coopRelayUrl } from "./CoopPanel";

interface GuestSink extends GamepadSink {
  /** The state since the last call, or null when nothing changed. */
  take(): CoopPadState | null;
}

function createGuestSink(): GuestSink {
  const buttons = Array.from({ length: 17 }, () => 0);
  const axes = [0, 0, 0, 0];
  let dirty = false;

  return {
    setButton(index, pressed) {
      if (!Number.isInteger(index) || index < 0 || index >= buttons.length) return;
      buttons[index] = pressed ? 1 : 0;
      dirty = true;
    },
    setAxis(index, value) {
      if (!Number.isInteger(index) || index < 0 || index >= axes.length) return;
      axes[index] = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
      dirty = true;
    },
    take() {
      if (!dirty) return null;
      dirty = false;
      return { b: [...buttons], a: [...axes] };
    },
  };
}

/**
 * The name the host sees. A `?name=` in the link picks one; a test uses it to
 * tell its guests apart.
 */
function guestName(): string {
  const chosen = new URLSearchParams(window.location.search).get("name")?.trim();
  if (chosen) return chosen.slice(0, 24);
  return `Guest ${Math.random().toString(36).slice(2, 5)}`;
}

/**
 * The page a guest opens from the host's link. It needs no account: it shows
 * the host's screen and sends back the touches of the on-screen gamepad.
 */
export function CoopGuestApp({ code }: { code: string }) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sinkRef = useRef<GuestSink | null>(null);
  if (!sinkRef.current) sinkRef.current = createGuestSink();
  const [state, setState] = useState<CoopGuestState>({ status: "connecting" });
  const [started, setStarted] = useState(false);
  const [hasPad, setHasPad] = useState(false);
  const [quality, setQuality] = useState<CoopQuality | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenAvailable = typeof document !== "undefined"
    && document.fullscreenEnabled !== false
    && typeof Element.prototype.requestFullscreen === "function";

  useEffect(() => {
    const onChange = (): void => setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = (): void => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    void containerRef.current?.requestFullscreen().catch(() => undefined);
  };

  useEffect(() => {
    const sink = sinkRef.current;
    if (!sink) return undefined;
    const guest = startCoopGuest({
      code,
      url: coopRelayUrl(),
      name: guestName(),
      onState: setState,
      onQuality: setQuality,
      onStream: (stream) => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        void video.play().catch(() => undefined);
      },
    });
    const timer = window.setInterval(() => {
      // A controller plugged into this device plays too, and takes over from the
      // touch layer while it is connected.
      const physical = findPhysicalPad();
      if (physical) {
        sink.take();
        guest.sendInput(readPadState(physical));
        setHasPad(true);
        return;
      }
      setHasPad(false);
      const padState = sink.take();
      if (padState) guest.sendInput(padState);
    }, COOP_INPUT_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      guest.close();
    };
  }, [code]);

  const live = state.status === "live";

  const errorText = state.code
    ? t(`coop.err.${state.code}`)
    : (state.message ?? t("coop.error"));
  const statusText =
    state.status === "live"
      ? null
      : state.status === "waiting"
        ? t("coop.joinHint")
        : state.status === "error"
          ? errorText
          : state.status === "closed"
            ? t("coop.closed")
            : t("coop.connecting");

  return (
    <div className="coop-guest" ref={containerRef}>
      <video ref={videoRef} className="coop-guest-video" autoPlay playsInline />

      {!live && (
        <div className="coop-guest-overlay">
          <h1>{t("coop.joinTitle")}</h1>
          {statusText && <p>{statusText}</p>}
          {!started && (
            <button
              type="button"
              className="coop-guest-start"
              onClick={() => {
                setStarted(true);
                void videoRef.current?.play().catch(() => undefined);
              }}
            >
              {t("coop.startAudio")}
            </button>
          )}
        </div>
      )}

      {live && !hasPad && <TouchControls sink={sinkRef.current ?? undefined} />}

      {live && hasPad && (
        <div className="coop-pad-badge" role="status">
          <Gamepad2 size={14} /> {t("coop.controller")}
        </div>
      )}

      {live && quality && (
        <div className={`coop-guest-quality is-${quality}`} role="status" aria-live="polite">
          <i aria-hidden="true" />
          {t(`coop.quality.${quality}`)}
        </div>
      )}

      <div className="coop-guest-actions">
        {fullscreenAvailable && (
          <button
            type="button"
            className="coop-guest-action"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? t("coop.exitFullscreen") : t("coop.fullscreen")}
            title={isFullscreen ? t("coop.exitFullscreen") : t("coop.fullscreen")}
          >
            {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
        )}
        <button type="button" className="coop-guest-action" onClick={() => { window.location.hash = ""; window.location.reload(); }}>
          <LogOut size={16} /> {t("coop.leave")}
        </button>
      </div>
    </div>
  );
}
