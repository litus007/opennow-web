import { Gauge, X } from "lucide-react";
import type { JSX } from "react";

import { useTranslation } from "../i18n";
import type { PreflightProfileId } from "../lib/streamPreflight";

export interface PreflightWarningProps {
  pathRttMs: number;
  nvidiaRttMs: number | null;
  recommendedProfileId: PreflightProfileId;
  currentProfileId: PreflightProfileId;
  onOpenStreamSettings: () => void;
  onDismiss: () => void;
}

export function PreflightWarning({
  pathRttMs,
  nvidiaRttMs,
  recommendedProfileId,
  currentProfileId,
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
                current: t(`settings.preflight.profiles.${currentProfileId}`),
              })
            : t("preflightWarning.body", {
                recommended: t(`settings.preflight.profiles.${recommendedProfileId}`),
                nvidia: nvidiaRttMs,
                current: t(`settings.preflight.profiles.${currentProfileId}`),
              })}
        </span>
      </div>
      <button type="button" className="preflight-warning-action" onClick={onOpenStreamSettings}>
        {t("preflightWarning.open")}
      </button>
    </div>
  );
}
