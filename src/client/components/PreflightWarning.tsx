import { Gauge, X } from "lucide-react";
import type { JSX } from "react";

import { useTranslation } from "../i18n";
import type { PreflightProfileId } from "../lib/streamPreflight";

export interface PreflightWarningProps {
  pathRttMs: number;
  nvidiaRttMs: number | null;
  recommendedProfileId: PreflightProfileId;
  /** The user's actual settings, e.g. "3840×2160 · 60 fps · 40 Mbps". */
  currentSettingsLabel: string;
  onOpenStreamSettings: () => void;
  onDismiss: () => void;
}

export function PreflightWarning({
  pathRttMs,
  nvidiaRttMs,
  recommendedProfileId,
  currentSettingsLabel,
  onOpenStreamSettings,
  onDismiss,
}: PreflightWarningProps): JSX.Element {
  const { t } = useTranslation();

  return (
    <div className="preflight-warning" role="status" aria-live="polite">
      <button type="button" className="preflight-warning-close" onClick={onDismiss} aria-label={t("common.close")}>
        <X size={13} />
      </button>

      <Gauge size={16} className="preflight-warning-icon" />
      <div className="preflight-warning-text">
        <strong>{t("preflightWarning.title", { ms: pathRttMs })}</strong>
        <span>
          {nvidiaRttMs === null
            ? t("preflightWarning.bodyNoNvidia", {
                recommended: t(`settings.preflight.profiles.${recommendedProfileId}`),
                current: currentSettingsLabel,
              })
            : t("preflightWarning.body", {
                recommended: t(`settings.preflight.profiles.${recommendedProfileId}`),
                nvidia: nvidiaRttMs,
                current: currentSettingsLabel,
              })}
        </span>
      </div>
      <button type="button" className="preflight-warning-action" onClick={onOpenStreamSettings}>
        {t("preflightWarning.open")}
      </button>
    </div>
  );
}
