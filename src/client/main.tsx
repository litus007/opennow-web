import React from "react";
import ReactDOM from "react-dom/client";
import { initLogCapture } from "@shared/logger";
import { installBrowserBridge } from "./api";
import { App } from "./App";
import { CoopGuestApp } from "./components/coop/CoopGuestApp";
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

function showBootFailure(splash: HTMLElement): void {
  if (splash.querySelector(".boot-failure")) return;
  splash.classList.add("is-failed");
  const box = document.createElement("div");
  box.className = "boot-failure";
  const title = document.createElement("strong");
  title.textContent = "Litsnow no ha pogut acabar de carregar";
  const body = document.createElement("p");
  body.textContent =
    "El navegador no ha executat l'aplicació. Recarrega; si torna a passar, obre la consola (F12) i mira l'error.";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Recarrega";
  button.addEventListener("click", () => window.location.reload());
  box.append(title, body, button);
  splash.append(box);
}

function dismissBootSplash(): void {
  const splash = document.getElementById("boot-splash");
  if (!splash) return;
  const root = document.getElementById("root");
  let hidden = false;
  const hide = (): void => {
    if (hidden) return;
    hidden = true;
    splash.classList.add("is-hidden");
    window.setTimeout(() => splash.remove(), 300);
  };

  // Hide only once React has painted something.
  const waitForRoot = (): void => {
    if (hidden) return;
    if (root && root.childElementCount > 0) {
      hide();
      return;
    }
    requestAnimationFrame(waitForRoot);
  };
  requestAnimationFrame(waitForRoot);

  // A deadline instead of a frame count: animation frames are throttled in
  // background tabs, and the whole point is to never sit on an empty page.
  window.setTimeout(() => {
    if (hidden) return;
    if (root && root.childElementCount > 0) {
      hide();
      return;
    }
    showBootFailure(splash);
  }, 4_000);
}

// Wait for React's first paint so the splash never hides over an empty root.
// Called directly (not through requestAnimationFrame) because a background tab
// never runs animation frames, and the deadline inside must still be armed.
// Runs before the render on purpose: a render that throws synchronously would
// otherwise stop this module and leave a blank page with no explanation.
dismissBootSplash();

// A co-op guest opens the host's link, which needs no account: it skips the app.
const coopCode = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("coop");

try {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <MotionProvider>
        {coopCode ? <CoopGuestApp code={coopCode} /> : <App />}
        {!coopCode && <MascotCorner />}
      </MotionProvider>
    </React.StrictMode>,
  );
} catch (error) {
  console.error("Litsnow failed to render", error);
  const splash = document.getElementById("boot-splash");
  if (splash) showBootFailure(splash);
}
