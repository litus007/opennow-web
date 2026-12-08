import { useEffect, useRef, useState } from "react";

import { measureQuickLatency } from "../lib/streamPreflight";

export interface LaunchPreflightState {
  appRttMs: number | null;
  nvidiaRttMs: number | null;
  pathRttMs: number | null;
  measuring: boolean;
}

/** Measurements are cheap but not free; a game selected within this window reuses them. */
const CACHE_TTL_MS = 3 * 60 * 1000;

let cache: { atMs: number; value: Omit<LaunchPreflightState, "measuring"> } | null = null;

/**
 * Measures the path as soon as a game is opened, so the warning about the
 * current settings can show up before the launch button is pressed.
 */
export function useLaunchPreflight(active: boolean, regionUrl: string): LaunchPreflightState {
  const [state, setState] = useState<LaunchPreflightState>(() => ({
    ...(cache?.value ?? { appRttMs: null, nvidiaRttMs: null, pathRttMs: null }),
    measuring: false,
  }));
  const runIdRef = useRef(0);

  useEffect(() => {
    if (!active) return;
    if (cache && Date.now() - cache.atMs < CACHE_TTL_MS) {
      setState({ ...cache.value, measuring: false });
      return;
    }

    const runId = ++runIdRef.current;
    setState((previous) => ({ ...previous, measuring: true }));
    void measureQuickLatency(regionUrl).then((result) => {
      cache = { atMs: Date.now(), value: result };
      if (runIdRef.current === runId) {
        setState({ ...result, measuring: false });
      }
    });
  }, [active, regionUrl]);

  return state;
}
