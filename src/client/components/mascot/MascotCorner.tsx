import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";

import { useTranslation } from "../../i18n";
import { detectNewerBuild } from "../../lib/selfCheck";
import { LitsMascot } from "./LitsMascot";

const HIDDEN_KEY = "litsnow.mascot.hidden";
const TIP_INTERVAL_MS = 45000;
const UPDATE_INTERVAL_MS = 10 * 60 * 1000;

function readHidden(): boolean {
  try {
    return window.localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

/** Companion in the corner: warns about a stale build and rotates small tips. */
export function MascotCorner(): JSX.Element | null {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState(readHidden);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [tipIndex, setTipIndex] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const check = async (): Promise<void> => {
      const newer = await detectNewerBuild().catch(() => null);
      if (!cancelled && newer) setUpdateAvailable(true);
    };
    void check();
    const interval = window.setInterval(() => void check(), UPDATE_INTERVAL_MS);
    const onFocus = (): void => {
      void check();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => setTipIndex((index) => index + 1), TIP_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, []);

  const dismiss = useCallback((): void => {
    setHidden(true);
    try {
      window.localStorage.setItem(HIDDEN_KEY, "1");
    } catch {
      // Private mode: the tip just comes back next time.
    }
  }, []);

  if (updateAvailable) {
    return (
      <div className="mascot-corner">
        <LitsMascot
          tone="alert"
          message={t("mascot.updateAvailable")}
          actionLabel={t("mascot.reload")}
          onAction={() => window.location.reload()}
          onDismiss={() => setUpdateAvailable(false)}
          dismissLabel={t("app.actions.close")}
        />
      </div>
    );
  }

  if (hidden) return null;

  const tips = [
    t("mascot.tipInstall"),
    t("mascot.tipQr"),
    t("mascot.tipDiagnostics"),
    t("mascot.tipSettings"),
  ];

  return (
    <div className="mascot-corner">
      <LitsMascot
        message={tips[tipIndex % tips.length]}
        onDismiss={dismiss}
        dismissLabel={t("app.actions.close")}
      />
    </div>
  );
}
