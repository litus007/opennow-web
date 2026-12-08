import { ArrowDownRight, X } from "lucide-react";
import type { JSX } from "react";

import { useTranslation } from "../i18n";
import { formatDuration, type SessionVerdict } from "../lib/sessionVerdict";
import { formatResolution, type PreflightProfile } from "../lib/streamPreflight";

export interface SessionVerdictCardProps {
  verdict: SessionVerdict;
  onApply: (profile: PreflightProfile) => void;
  onDismiss: () => void;
}

export function SessionVerdictCard({ verdict, onApply, onDismiss }: SessionVerdictCardProps): JSX.Element {
  const { t } = useTranslation();
  const profile = verdict.suggestedProfile;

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
        {t(`sessionVerdict.issues.${verdict.issue}.body`, {
          loss: verdict.lossPercent,
          jitter: verdict.jitterMs,
          fps: verdict.avgFps,
        })}
      </p>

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
          <dt>{t("sessionVerdict.fps")}</dt>
          <dd>{`${verdict.avgFps} / ${verdict.minFps}`}</dd>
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
        {profile && (
          <button type="button" className="session-verdict-apply" onClick={() => onApply(profile)}>
            <ArrowDownRight size={14} />
            {t("sessionVerdict.apply", {
              profile: t(`settings.preflight.profiles.${profile.id}`),
              bitrate: profile.maxBitrateMbps,
            })}
          </button>
        )}
        <button type="button" className="session-verdict-dismiss" onClick={onDismiss}>
          {profile ? t("sessionVerdict.keep") : t("sessionVerdict.close")}
        </button>
      </div>
    </div>
  );
}
