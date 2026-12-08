import { Timer, X } from "lucide-react";
import type { JSX } from "react";

import { useTranslation } from "../i18n";

export interface QueuedSessionPromptProps {
  gameTitle: string;
  queuePosition?: number;
  onResume: () => void;
  onDismiss: () => void;
}

/**
 * Shown after a reload when a launch was still waiting for a rig. Reuses the
 * pre-flight banner styling so both hints look like the same kind of thing.
 */
export function QueuedSessionPrompt({
  gameTitle,
  queuePosition,
  onResume,
  onDismiss,
}: QueuedSessionPromptProps): JSX.Element {
  const { t } = useTranslation();

  return (
    <div className="preflight-warning queue-resume-prompt" role="status" aria-live="polite">
      <button type="button" className="preflight-warning-close" onClick={onDismiss} aria-label={t("common.close")}>
        <X size={13} />
      </button>

      <Timer size={16} className="preflight-warning-icon" />
      <div className="preflight-warning-text">
        <strong>{t("queueResume.title", { title: gameTitle })}</strong>
        <span>
          {queuePosition
            ? t("queueResume.body", { position: queuePosition })
            : t("queueResume.bodyNoPosition")}
        </span>
      </div>
      <button type="button" className="preflight-warning-action" onClick={onResume}>
        {t("queueResume.resume")}
      </button>
    </div>
  );
}
