import React from "react";
import ReactDOM from "react-dom/client";
import { initLogCapture } from "@shared/logger";
import { installBrowserBridge } from "./api";
import { App } from "./App";
import { MascotCorner } from "./components/mascot/MascotCorner";
import { MotionProvider } from "./components/MotionProvider";
import { initializeLocale } from "./i18n";
import "./styles.css";

installBrowserBridge();

// The installed app gets a waiting screen while a cold server boots. Development
// keeps the plain dev server so edits are never served from a cache.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
  });
}

// Initialize log capture for the browser renderer.
initLogCapture("renderer");
void initializeLocale();

function dismissBootSplash(): void {
  const splash = document.getElementById("boot-splash");
  if (!splash) return;
  const root = document.getElementById("root");
  let frames = 0;
  const hide = (): void => {
    splash.classList.add("is-hidden");
    window.setTimeout(() => splash.remove(), 300);
  };
  // Hide only once React has painted something, with a short fallback so a
  // broken render can never leave the splash covering the page forever.
  const waitForRoot = (): void => {
    frames += 1;
    if ((root && root.childElementCount > 0) || frames > 120) {
      hide();
      return;
    }
    requestAnimationFrame(waitForRoot);
  };
  requestAnimationFrame(waitForRoot);
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <MotionProvider>
      <App />
      <MascotCorner />
    </MotionProvider>
  </React.StrictMode>,
);

// Wait for React's first paint so the splash never hides over an empty root.
requestAnimationFrame(dismissBootSplash);
