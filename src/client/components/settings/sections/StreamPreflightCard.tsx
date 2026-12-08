import { Gauge, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import type { JSX } from "react";

import { useTranslation } from "../../../i18n";
import {
  formatResolution,
  measureConnection,
  type PreflightProfile,
  type PreflightResult,
} from "../../../lib/streamPreflight";

export interface StreamPreflightCardProps {
  regionUrl?: string;
  resolutionValues: string[];
  currentResolution: string;
  currentFps: number;
  currentMaxBitrateMbps: number;
  onApply: (profile: PreflightProfile) => void;
}

export function StreamPreflightCard({
  regionUrl,
  resolutionValues,
  currentResolution,
  currentFps,
  currentMaxBitrateMbps,
  onApply,
}: StreamPreflightCardProps): JSX.Element {
  const { t } = useTranslation();
  const [measuring, setMeasuring] = useState(false);
  const [result, setResult] = useState<PreflightResult | null>(null);
  const [applied, setApplied] = useState(false);

  const run = async (): Promise<void> => {
    setMeasuring(true);
    setApplied(false);
    try {
      setResult(await measureConnection(regionUrl));
    } finally {
      setMeasuring(false);
    }
  };

  const apply = (): void => {
    if (!result) return;
    onApply(result.profile);
    setApplied(true);
  };

  const profile = result?.profile ?? null;
  const resolutionAvailable = profile
    ? resolutionValues.length === 0 || resolutionValues.includes(profile.resolution)
    : true;
  const alreadyMatches = profile
    ? currentResolution === profile.resolution &&
      currentFps === profile.fps &&
      currentMaxBitrateMbps === profile.maxBitrateMbps
    : false;

  return (
    <div className="settings-row settings-row--column preflight">
      <label className="settings-label settings-label--with-icon">
        <Gauge size={15} className="settings-label-icon" />
        {t("settings.preflight.title")}
        <span className="settings-hint">{t("settings.preflight.hint")}</span>
      </label>

      <div className="preflight-body">
        <button type="button" className="settings-export-logs-btn" onClick={() => void run()} disabled={measuring}>
          <RefreshCw size={14} className={measuring ? "is-spinning" : undefined} />
          {measuring ? t("settings.preflight.measuring") : t("settings.preflight.measure")}
        </button>

        {result && (
          <>
            <div className="preflight-metrics">
              <span className="preflight-metric">
                {t("settings.preflight.latency")}{" "}
                <strong>{result.rttMs === null ? t("settings.preflight.unknown") : `${result.rttMs} ms`}</strong>
              </span>
              <span className="preflight-metric">
                {t("settings.preflight.nvidiaLatency")}{" "}
                <strong>
                  {result.nvidiaRttMs === null ? t("settings.preflight.unknown") : `${result.nvidiaRttMs} ms`}
                </strong>
              </span>
              <span className="preflight-metric preflight-metric--total">
                {t("settings.preflight.pathLatency")}{" "}
                <strong>{result.pathRttMs === null ? t("settings.preflight.unknown") : `~${result.pathRttMs} ms`}</strong>
              </span>
              <span className="preflight-metric">
                {t("settings.preflight.bandwidth")}{" "}
                <strong>
                  {result.downMbps === null ? t("settings.preflight.unknown") : `~${result.downMbps} Mbps`}
                </strong>
              </span>
            </div>

            {result.nvidiaHost && (
              <span className="preflight-via">{t("settings.preflight.via", { host: result.nvidiaHost })}</span>
            )}

            <div className="preflight-suggestion">
              <Sparkles size={14} />
              <span>
                {t("settings.preflight.suggested", {
                  profile: t(`settings.preflight.profiles.${result.profile.id}`),
                  resolution: formatResolution(result.profile.resolution),
                  fps: result.profile.fps,
                  bitrate: result.profile.maxBitrateMbps,
                })}
              </span>
            </div>

            {!resolutionAvailable && (
              <p className="preflight-note">{t("settings.preflight.resolutionUnavailable", {
                resolution: formatResolution(result.profile.resolution),
              })}</p>
            )}

            <button
              type="button"
              className="preflight-apply"
              onClick={apply}
              disabled={alreadyMatches || applied}
            >
              {applied || alreadyMatches ? t("settings.preflight.applied") : t("settings.preflight.apply")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
