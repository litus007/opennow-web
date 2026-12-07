import type { JSX } from "react";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";

import { useTranslation } from "../i18n";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  return (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * Install entry point for the browser build. Chrome and Edge fire
 * beforeinstallprompt when the manifest and the user engagement checks pass, so
 * the button only exists while the browser is actually willing to install.
 */
export function InstallAppButton(): JSX.Element | null {
  const { t } = useTranslation();
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(isStandalone);

  useEffect(() => {
    const onBeforeInstall = (event: Event): void => {
      event.preventDefault();
      setInstallEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = (): void => {
      setInstalled(true);
      setInstallEvent(null);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (installed || !installEvent) return null;

  const install = async (): Promise<void> => {
    const event = installEvent;
    setInstallEvent(null);
    await event.prompt();
    await event.userChoice.catch(() => null);
  };

  return (
    <button
      type="button"
      className="navbar-install"
      title={t("app.actions.installApp")}
      onClick={() => void install()}
    >
      <Download size={14} />
      <span>{t("app.actions.installApp")}</span>
    </button>
  );
}
