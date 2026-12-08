import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";

import { useTranslation } from "../../../i18n";
import {
  clearCachesAndReload,
  requestMicrophonePermission,
  runSelfChecks,
  type SelfCheckId,
  type SelfCheckResult,
} from "../../../lib/selfCheck";
import { LitsMascot } from "../../mascot/LitsMascot";

const CHECK_LABEL_KEYS: Record<SelfCheckId, string> = {
  server: "settings.diagnostics.checks.server",
  update: "settings.diagnostics.checks.update",
  serviceWorker: "settings.diagnostics.checks.serviceWorker",
  webrtc: "settings.diagnostics.checks.webrtc",
  microphone: "settings.diagnostics.checks.microphone",
  storage: "settings.diagnostics.checks.storage",
  install: "settings.diagnostics.checks.install",
};

const ACTION_LABEL_KEYS: Record<NonNullable<SelfCheckResult["action"]>, string> = {
  reload: "settings.diagnostics.actions.reload",
  clearCaches: "settings.diagnostics.actions.clearCaches",
  microphone: "settings.diagnostics.actions.microphone",
};

export interface SettingsDiagnosticsSectionProps {
  showAll: boolean;
}

export function SettingsDiagnosticsSection({ showAll }: SettingsDiagnosticsSectionProps): JSX.Element {
  const { t } = useTranslation();
  const [results, setResults] = useState<SelfCheckResult[] | null>(null);
  const [running, setRunning] = useState(false);
  const [runningAction, setRunningAction] = useState<string | null>(null);

  const run = useCallback(async (): Promise<void> => {
    setRunning(true);
    try {
      setResults(await runSelfChecks());
    } finally {
      setRunning(false);
    }
  }, []);

  useEffect(() => {
    void run();
  }, [run]);

  const handleAction = useCallback(
    async (result: SelfCheckResult): Promise<void> => {
      if (!result.action) return;
      setRunningAction(result.action);
      try {
        if (result.action === "reload") {
          window.location.reload();
          return;
        }
        if (result.action === "clearCaches") {
          await clearCachesAndReload();
          return;
        }
        await requestMicrophonePermission();
        await run();
      } finally {
        setRunningAction(null);
      }
    },
    [run],
  );

  const problems = (results ?? []).filter((result) => result.status !== "ok");
  const mascotMessage = results === null
    ? t("settings.diagnostics.checking")
    : problems.length === 0
      ? t("settings.diagnostics.allGood")
      : t("settings.diagnostics.issues", { count: problems.length });

  return (
    <section className="settings-section">
      {showAll && <div className="settings-section-context">{t("settings.sections.diagnostics")}</div>}
      <div className="settings-section-header">
        <h2>{t("settings.sections.diagnostics")}</h2>
        <button
          type="button"
          className="settings-export-logs-btn"
          onClick={() => void run()}
          disabled={running}
        >
          <RefreshCw size={14} className={running ? "is-spinning" : undefined} />
          {running ? t("settings.diagnostics.checking") : t("settings.diagnostics.rerun")}
        </button>
      </div>

      <div className="diagnostics-mascot">
        <LitsMascot tone={problems.length > 0 ? "alert" : "happy"} message={mascotMessage} />
      </div>

      <div className="settings-rows">
        {(results ?? []).map((result) => (
          <div key={result.id} className={`selfcheck-row selfcheck-row--${result.status}`}>
            <span className="selfcheck-dot" aria-hidden="true" />
            <div className="selfcheck-main">
              <span className="selfcheck-label">{t(CHECK_LABEL_KEYS[result.id])}</span>
              <span className="selfcheck-detail">{result.detail}</span>
            </div>
            <span className={`selfcheck-state selfcheck-state--${result.status}`}>
              {t(`settings.diagnostics.status.${result.status}`)}
            </span>
            {result.action && (
              <button
                type="button"
                className="selfcheck-action"
                onClick={() => void handleAction(result)}
                disabled={runningAction !== null}
              >
                {t(ACTION_LABEL_KEYS[result.action])}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
