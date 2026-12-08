import { ArrowDownRight, X } from "lucide-react";
import type { JSX } from "react";

import { useTranslation } from "../i18n";
import { formatDuration, type SessionSuggestion, type SessionVerdict } from "../lib/sessionVerdict";
import { formatResolution } from "../lib/streamPreflight";

export interface SessionVerdictCardProps {
  verdict: SessionVerdict;
  onApply: (suggestion: SessionSuggestion) => void;
  onDismiss: () => void;
}

export function SessionVerdictCard({ verdict, onApply, onDismiss }: SessionVerdictCardProps): JSX.Element {
  const { t } = useTranslation();
  const suggestion = verdict.suggestion;

  const applyLabel = suggestion
    ? suggestion.change === "bitrate"
      ? t("sessionVerdict.apply.bitrate", { bitrate: suggestion.maxBitrateMbps })
      : suggestion.change === "fps"
        ? t("sessionVerdict.apply.fps", { fps: suggestion.fps })
        : t("sessionVerdict.apply.resolution", { resolution: formatResolution(suggestion.resolution) })
    : null;

  return (
    <div className="session-verdict" role="status" aria-live="polite">
      <button type="button" className="session-verdict-close" onClick={onDismiss} aria-label={t("common.close")}>
        <X size={14} />
      </button>

      <div className="session-verdict-kicker">{t("sessionVerdict.kicker")}</div>
      <h3 className="session-verdict-title">
        {t(`sessionVerdict.issues.${verdict.issue}.title`)}
      </h3>
      <p className="session-verdict-body">
        {t(
          verdict.issue !== "stable" && suggestion?.change === "resolution"
            ? `sessionVerdict.issues.${verdict.issue}.bodyResolution`
            : `sessionVerdict.issues.${verdict.issue}.body`,
          {
            loss: verdict.lossPercent,
            lossPeak: verdict.lossPeakPercent,
            jitter: verdict.jitterMs,
            jitterPeak: verdict.jitterPeakMs,
            fps: verdict.medianFps,
            resolution: suggestion ? formatResolution(suggestion.resolution) : "",
          },
        )}
      </p>

      {verdict.routeWorseThanPreflight && verdict.preflightPathRttMs !== null && (
        <p className="session-verdict-route">
          {t("sessionVerdict.routeWorse", {
            preflight: verdict.preflightPathRttMs,
            real: verdict.rttMs,
          })}
        </p>
      )}

      <dl className="session-verdict-metrics">
        <div>
          <dt>{t("sessionVerdict.duration")}</dt>
          <dd>{formatDuration(verdict.durationMs)}</dd>
        </div>
        <div>
          <dt>{t("sessionVerdict.loss")}</dt>
          <dd>{`${verdict.lossPercent}%`}</dd>
        </div>
        <div>
          <dt>{t("sessionVerdict.jitter")}</dt>
          <dd>{`${verdict.jitterMs} ms`}</dd>
        </div>
        <div>
          <dt>{t("sessionVerdict.rtt")}</dt>
          <dd>{verdict.rttMs > 0 ? `${verdict.rttMs} / ${verdict.rttPeakMs} ms` : "—"}</dd>
        </div>
        <div>
          <dt>{t("sessionVerdict.fps")}</dt>
          <dd>{`${verdict.medianFps} / ${verdict.minFps}`}</dd>
        </div>
        <div>
          <dt>{t("sessionVerdict.resolution")}</dt>
          <dd>{verdict.resolution ? formatResolution(verdict.resolution) : "—"}</dd>
        </div>
        <div>
          <dt>{t("sessionVerdict.codec")}</dt>
          <dd>{verdict.codec || "—"}</dd>
        </div>
      </dl>

      <div className="session-verdict-actions">
        {suggestion && applyLabel && (
          <button type="button" className="session-verdict-apply" onClick={() => onApply(suggestion)}>
            <ArrowDownRight size={14} />
            {applyLabel}
          </button>
        )}
        <button type="button" className="session-verdict-dismiss" onClick={onDismiss}>
          {suggestion ? t("sessionVerdict.keep") : t("sessionVerdict.close")}
        </button>
      </div>
    </div>
  );
}
