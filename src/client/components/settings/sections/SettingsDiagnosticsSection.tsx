import { Check, Copy, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";
import type { Settings, StreamRegion } from "@shared/gfn";

import { useTranslation } from "../../../i18n";
import { buildDiagnosticReport, type DiagnosticLatencies } from "../../../lib/diagnosticsReport";
import { loadLastSessionVerdict } from "../../../lib/lastSessionVerdict";
import {
  fastestRegion,
  loadStoredRegionLatencyScope,
  loadStoredRegionNvidiaLatency,
} from "../../../lib/regionLatency";
import { loadStoredRegionPingResults } from "../../../utils/pingResultsStorage";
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
  settings: Settings;
  regions: StreamRegion[];
}

/**
 * Whatever the region picker and the pre-flight already measured, without
 * firing new probes just to fill a report.
 */
function collectLatencies(settings: Settings, regions: StreamRegion[]): {
  regionName: string | null;
  latencies: DiagnosticLatencies;
} {
  const pingByUrl = loadStoredRegionPingResults();
  const nvidiaByUrl = loadStoredRegionNvidiaLatency();
  const scope = loadStoredRegionLatencyScope();
  const selectedUrl = settings.region.trim();

  const fastest = fastestRegion(
    [...nvidiaByUrl.entries()].map(([url, rttMs]) => ({ url, rttMs, host: null })),
  );
  const fastestRegionName = fastest
    ? regions.find((region) => region.url === fastest.url)?.name ?? fastest.url
    : null;

  // With an explicit region, report that one; on auto, the fastest measured.
  const reportUrl = selectedUrl || fastest?.url || "";

  return {
    regionName: selectedUrl
      ? regions.find((region) => region.url === selectedUrl)?.name ?? null
      : fastestRegionName,
    latencies: {
      browserPingMs: reportUrl ? pingByUrl?.get(reportUrl) ?? null : null,
      serverNvidiaMs: reportUrl ? nvidiaByUrl.get(reportUrl) ?? null : null,
      fastestRegionName,
      fastestRegionMs: fastest?.rttMs ?? null,
      measuredRegions: scope?.measured ?? null,
      totalRegions: scope?.total ?? null,
    },
  };
}

export function SettingsDiagnosticsSection({ showAll, settings, regions }: SettingsDiagnosticsSectionProps): JSX.Element {
  const { t } = useTranslation();
  const [results, setResults] = useState<SelfCheckResult[] | null>(null);
  const [running, setRunning] = useState(false);
  const [copied, setCopied] = useState(false);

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

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopyReport = useCallback(async (): Promise<void> => {
    const { regionName, latencies } = collectLatencies(settings, regions);
    const report = buildDiagnosticReport({ settings, t, regionName, latencies, lastVerdict: loadLastSessionVerdict() });
    try {
      await navigator.clipboard.writeText(report);
    } catch {
      // Clipboard API can be blocked (permissions, insecure context): fall back
      // to a temporary selection the browser still allows copying from.
      const area = document.createElement("textarea");
      area.value = report;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      try {
        document.execCommand("copy");
      } catch {
        // Nothing else to do; the user still has the rerun button.
      }
      area.remove();
    }
    setCopied(true);
  }, [regions, settings, t]);

  const handleAction = useCallback(
    async (result: SelfCheckResult): Promise<void> => {
      if (result.action === "reload") {
        window.location.reload();
        return;
      }
      if (result.action === "clearCaches") {
        await clearCachesAndReload();
        return;
      }
      if (result.action === "microphone") {
        await requestMicrophonePermission();
        await run();
      }
    },
    [run],
  );

  const problems = (results ?? []).filter((result) => result.status !== "ok");
  const mascotMessage = results === null
    ? t("settings.diagnostics.checking")
    : problems.length === 0
      ? t("settings.diagnostics.allGood")
      : problems.length === 1
        ? t("settings.diagnostics.issuesOne")
        : t("settings.diagnostics.issuesMany", { count: problems.length });

  return (
    <section className="settings-section">
      {showAll && <div className="settings-section-context">{t("settings.sections.diagnostics")}</div>}
      <div className="settings-section-header">
        <h2>{t("settings.sections.diagnostics")}</h2>
        <div className="settings-section-actions">
          <button
            type="button"
            className="settings-export-logs-btn"
            onClick={() => void handleCopyReport()}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? t("settings.diagnostics.copied") : t("settings.diagnostics.copyReport")}
          </button>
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
                disabled={running}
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
