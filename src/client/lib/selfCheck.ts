/**
 * Self checks for the browser build. Everything here is read-only: it gathers
 * facts about the running client so the diagnostics panel can explain them and
 * offer a fix, instead of leaving the user with a blank screen.
 */

export type CheckStatus = "ok" | "warn" | "fail";
export type SelfCheckAction = "reload" | "clearCaches" | "microphone";

export type SelfCheckId =
  | "server"
  | "update"
  | "serviceWorker"
  | "webrtc"
  | "microphone"
  | "storage"
  | "install";

export interface SelfCheckResult {
  id: SelfCheckId;
  status: CheckStatus;
  detail: string;
  action?: SelfCheckAction;
}

const TIMEOUT_MS = 8000;
const BUNDLE_PATTERN = /\/assets\/index-[A-Za-z0-9_-]+\.js/;

async function fetchWithTimeout(url: string, timeoutMs = TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { cache: "no-store", signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

/** Path of the JavaScript bundle this page is actually running. */
export function currentBundlePath(): string | null {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src*="assets/"]');
  if (!script) return null;
  try {
    return new URL(script.src, window.location.href).pathname;
  } catch {
    return null;
  }
}

/**
 * Compares our bundle with the one the server is currently handing out.
 * Returns the newer path when the page is stale, or null when it is current.
 */
export async function detectNewerBuild(): Promise<string | null> {
  const current = currentBundlePath();
  if (!current) return null;
  try {
    const response = await fetchWithTimeout(`/index.html?build=${Date.now()}`, 5000);
    if (!response.ok) return null;
    const html = await response.text();
    const match = html.match(BUNDLE_PATTERN);
    if (!match) return null;
    return match[0] === current ? null : match[0];
  } catch {
    return null;
  }
}

async function checkServer(): Promise<SelfCheckResult> {
  const started = performance.now();
  try {
    const response = await fetchWithTimeout("/api/health", TIMEOUT_MS);
    const elapsed = Math.round(performance.now() - started);
    if (!response.ok) {
      return { id: "server", status: "fail", detail: `HTTP ${response.status} · ${elapsed} ms`, action: "reload" };
    }
    return { id: "server", status: elapsed > 3000 ? "warn" : "ok", detail: `${elapsed} ms` };
  } catch {
    const elapsed = Math.round(performance.now() - started);
    return { id: "server", status: "fail", detail: `${elapsed} ms`, action: "reload" };
  }
}

async function checkUpdate(): Promise<SelfCheckResult> {
  const current = currentBundlePath();
  if (!current) {
    return { id: "update", status: "warn", detail: "dev build" };
  }
  try {
    const newer = await detectNewerBuild();
    if (newer) {
      return { id: "update", status: "warn", detail: newer.replace("/assets/", ""), action: "reload" };
    }
    return { id: "update", status: "ok", detail: current.replace("/assets/", "") };
  } catch {
    return { id: "update", status: "warn", detail: "—" };
  }
}

async function checkServiceWorker(): Promise<SelfCheckResult> {
  if (!("serviceWorker" in navigator)) {
    return { id: "serviceWorker", status: "warn", detail: "—" };
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const shells = (await caches.keys()).filter((name) => name.startsWith("litsnow-shell-"));
    if (!registration?.active) {
      return { id: "serviceWorker", status: "warn", detail: "—", action: "reload" };
    }
    return {
      id: "serviceWorker",
      status: shells.length > 0 ? "ok" : "warn",
      detail: shells.length > 0 ? shells.join(", ") : registration.active.state,
      action: shells.length > 0 ? undefined : "clearCaches",
    };
  } catch {
    return { id: "serviceWorker", status: "warn", detail: "—", action: "clearCaches" };
  }
}

function detectVideoCodecs(): string[] {
  const found: string[] = [];
  try {
    const capabilities = RTCRtpReceiver.getCapabilities?.("video");
    for (const codec of capabilities?.codecs ?? []) {
      const mime = String(codec.mimeType ?? "").toUpperCase();
      if (mime.includes("H264") && !found.includes("H.264")) found.push("H.264");
      if (mime.includes("AV1") && !found.includes("AV1")) found.push("AV1");
      if (mime.includes("VP9") && !found.includes("VP9")) found.push("VP9");
    }
  } catch {
    // Old engines without getCapabilities; an empty list is reported below.
  }
  return found;
}

async function checkWebRtc(): Promise<SelfCheckResult> {
  const supported = typeof RTCPeerConnection !== "undefined" && typeof RTCRtpReceiver !== "undefined";
  if (!supported) {
    return { id: "webrtc", status: "fail", detail: "—" };
  }
  const codecs = detectVideoCodecs();
  return {
    id: "webrtc",
    status: codecs.length > 0 ? "ok" : "warn",
    detail: codecs.length > 0 ? codecs.join(" · ") : "—",
  };
}

async function checkMicrophone(): Promise<SelfCheckResult> {
  if (!navigator.permissions?.query) {
    return { id: "microphone", status: "warn", detail: "—" };
  }
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    if (status.state === "granted") {
      return { id: "microphone", status: "ok", detail: status.state };
    }
    return {
      id: "microphone",
      status: status.state === "denied" ? "fail" : "warn",
      detail: status.state,
      action: status.state === "denied" ? undefined : "microphone",
    };
  } catch {
    return { id: "microphone", status: "warn", detail: "—" };
  }
}

async function checkStorage(): Promise<SelfCheckResult> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    const usedMb = Math.round((estimate?.usage ?? 0) / (1024 * 1024));
    const quotaMb = Math.round((estimate?.quota ?? 0) / (1024 * 1024));
    return {
      id: "storage",
      status: quotaMb > 0 && usedMb / quotaMb > 0.9 ? "warn" : "ok",
      detail: `${usedMb} MB / ${quotaMb} MB`,
    };
  } catch {
    return { id: "storage", status: "warn", detail: "—" };
  }
}

function checkInstall(): SelfCheckResult {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return {
    id: "install",
    status: "ok",
    detail: standalone ? "standalone" : "browser",
  };
}

export async function runSelfChecks(): Promise<SelfCheckResult[]> {
  return Promise.all([
    checkServer(),
    checkUpdate(),
    checkServiceWorker(),
    checkWebRtc(),
    checkMicrophone(),
    checkStorage(),
    Promise.resolve(checkInstall()),
  ]);
}

export async function clearCachesAndReload(): Promise<void> {
  try {
    const names = await caches.keys();
    await Promise.all(names.map((name) => caches.delete(name)));
    const registration = await navigator.serviceWorker?.getRegistration();
    await registration?.unregister();
  } finally {
    window.location.reload();
  }
}

export async function requestMicrophonePermission(): Promise<string> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    return "granted";
  } catch {
    return "denied";
  }
}
