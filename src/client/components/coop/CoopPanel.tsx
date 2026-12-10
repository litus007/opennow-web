import { useEffect, useRef, useState } from "react";
import { Check, Copy, Users, X } from "lucide-react";

import { startCoopHost, type CoopHostState } from "../../platforms/coop/coopHost";
import { coopQualityFromStream } from "../../platforms/coop/coopQuality";
import type { StreamDiagnosticsStore } from "../../utils/streamDiagnosticsStore";
import { useStreamDiagnosticsSelector } from "../../utils/streamDiagnosticsStore";
import { useTranslation } from "../../i18n";

interface CoopPanelProps {
  /** The host's own game video; taken once, when the panel opens. */
  getStream: () => MediaStream | null;
  /** Numbers of the host's own stream: its link to the game server. */
  diagnosticsStore: StreamDiagnosticsStore;
  onClose: () => void;
}

/** The relay only carries the handshake; the video goes device to device. */
export function coopRelayUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/coop`;
}

/** The page a guest opens on another device of the same network. */
export function coopGuestLink(code: string): string {
  return `${window.location.origin}${window.location.pathname}#coop=${code}`;
}

export function CoopPanel({ getStream, diagnosticsStore, onClose }: CoopPanelProps) {
  const { t } = useTranslation();
  const hostLink = useStreamDiagnosticsSelector(
    diagnosticsStore,
    (stats) => ({ rttMs: stats.rttMs, packetLossPercent: stats.packetLossPercent }),
    (previous, next) => previous.rttMs === next.rttMs && previous.packetLossPercent === next.packetLossPercent,
  );
  const hostQuality = coopQualityFromStream(hostLink);
  const [stream] = useState<MediaStream | null>(() => getStream());
  const [state, setState] = useState<CoopHostState>({ status: "connecting", code: null, guests: [] });
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!stream || stream.getTracks().length === 0) {
      setState({ status: "error", code: null, guests: [], message: t("coop.noVideo") });
      return undefined;
    }
    const host = startCoopHost({
      stream,
      url: coopRelayUrl(),
      name: t("coop.host"),
      onState: setState,
    });
    return () => host.close();
  }, [stream, t]);

  useEffect(() => () => {
    if (copiedTimer.current !== undefined) window.clearTimeout(copiedTimer.current);
  }, []);

  const link = state.code ? coopGuestLink(state.code) : "";
  const slowGuests = state.guests.filter((guest) => guest.connected && guest.slow);

  const copyLink = async (): Promise<void> => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      if (copiedTimer.current !== undefined) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // A browser that refuses the clipboard still shows the link to copy by hand.
      setCopied(false);
    }
  };

  const statusText =
    state.status === "waiting"
      ? t("coop.waiting")
      : state.status === "live"
        ? t("coop.live")
        : state.status === "closed"
          ? t("coop.closed")
          : state.status === "error"
            ? (state.message ?? t("coop.error"))
            : t("coop.connecting");

  return (
    <div className="coop-panel" role="dialog" aria-label={t("coop.share")}>
      <div className="coop-panel-header">
        <span className="coop-panel-title"><Users size={16} /> {t("coop.share")}</span>
        <button type="button" className="coop-panel-close" onClick={onClose} aria-label={t("coop.close")}>
          <X size={16} />
        </button>
      </div>

      {state.code && (
        <>
          <div className="coop-code-block">
            <span className="coop-label">{t("coop.code")}</span>
            <strong className="coop-code">{state.code}</strong>
          </div>
          <div className="coop-link-row">
            <input className="coop-link" readOnly value={link} aria-label={t("coop.link")} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="coop-copy" onClick={() => void copyLink()}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? t("coop.copied") : t("coop.copy")}
            </button>
          </div>
          <p className="coop-hint">{t("coop.guestHint")}</p>
        </>
      )}

      <div className="coop-status">{statusText}</div>

      <div className="coop-own-link">
        <span className="coop-label">{t("coop.yourLink")}</span>
        {hostQuality ? (
          <span className={`coop-quality is-${hostQuality}`} title={t(`coop.quality.${hostQuality}`)}>
            <i aria-hidden="true" />
            {t(`coop.quality.${hostQuality}`)}
          </span>
        ) : (
          <span className="coop-hint">{t("coop.yourLinkUnknown")}</span>
        )}
      </div>

      {slowGuests.length > 0 && (
        <p className="coop-warning" role="alert">
          {t("coop.poorLinkWarning", { name: slowGuests.map((guest) => guest.name).join(", ") })}
        </p>
      )}

      <div className="coop-players">
        <span className="coop-label">{t("coop.players")}</span>
        {state.guests.length === 0 ? (
          <span className="coop-hint">{t("coop.noGuests")}</span>
        ) : (
          state.guests.map((guest) => (
            <span key={guest.id} className={`coop-player ${guest.connected ? "is-live" : ""}`}>
              {guest.name}
              {guest.connected && guest.quality && (
                <span
                  className={`coop-quality is-${guest.quality}`}
                  title={t(`coop.quality.${guest.quality}`)}
                  aria-label={t(`coop.quality.${guest.quality}`)}
                >
                  <i aria-hidden="true" />
                  {t(`coop.quality.${guest.quality}`)}
                </span>
              )}
            </span>
          ))
        )}
      </div>
    </div>
  );
}
