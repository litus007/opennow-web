/**
 * Browser test for local co-op.
 *
 * One page is the host: a canvas plays the game screen and the real co-op host
 * code shares it. Another page is the guest: the real client page of a guest.
 * The test gives the guest a simulated controller and then reads the pads of
 * the host, which is where the game would read them.
 *
 * Run it with `node scripts/coop-e2e.mjs` (or `bun scripts/coop-e2e.mjs`).
 * It starts its own server and its own browser window, and closes both.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const START_TIMEOUT_MS = 60_000;
const GUEST_TIMEOUT_MS = 30_000;
const PAD_TIMEOUT_MS = 20_000;

const BROWSER_CANDIDATES = [
  process.env.COOP_E2E_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function findBrowser() {
  for (const path of BROWSER_CANDIDATES) {
    if (existsSync(path)) return path;
  }
  throw new Error("No Chrome or Edge found. Set COOP_E2E_BROWSER to the browser path.");
}

async function freePort() {
  const probe = createServer();
  await new Promise((done, fail) => probe.once("error", fail).listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

async function waitFor(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}. Last: ${JSON.stringify(last)}`);
}

/** A small client for the browser's debugging protocol. */
class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const entry = message.id ? this.pending.get(message.id) : null;
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) entry.fail(new Error(message.error.message));
      else entry.done(message.result);
    });
  }

  static async connect(wsUrl) {
    const socket = new WebSocket(wsUrl);
    await new Promise((done, fail) => {
      socket.addEventListener("open", done, { once: true });
      socket.addEventListener("error", () => fail(new Error("DevTools socket failed")), { once: true });
    });
    return new Cdp(socket);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((done, fail) => {
      this.pending.set(id, { done, fail });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const answer = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (answer.exceptionDetails) {
      throw new Error(answer.exceptionDetails.exception?.description ?? "Page error");
    }
    return answer.result?.value;
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // Already closed.
    }
  }
}

async function openPage(browserUrl, url) {
  const base = browserUrl.replace(/^ws:\/\//, "http://").replace(/\/devtools\/browser\/.*$/, "");
  const response = await fetch(`${base}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
  if (!response.ok) throw new Error(`Could not open a page: ${response.status}`);
  const target = await response.json();
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  return { cdp, id: target.id, base };
}

/**
 * Replaces the stats of the guest's own peer with fixed counters, so a test can
 * see the reading of that page and of no other. `getStats` is looked up on the
 * prototype at call time, so the running connection picks this up.
 */
async function patchGuestStats(page, bad) {
  await page.cdp.evaluate(`(() => {
    let tick = 0;
    RTCPeerConnection.prototype.getStats = async () => {
      tick += 1;
      const entries = [
        { id: "I-V", type: "inbound-rtp", kind: "video", packetsReceived: 100 * tick, packetsLost: ${bad ? 10 : 0} * tick },
        { id: "I-A", type: "inbound-rtp", kind: "audio", packetsReceived: 10 * tick, packetsLost: ${bad ? 50 : 0} * tick },
        { id: "P-OK", type: "candidate-pair", state: "succeeded", currentRoundTripTime: 0.02 },
      ];
      return { forEach: (callback) => entries.forEach((entry) => callback(entry)) };
    };
    return true;
  })()`);
}

/** The quality line the guest page shows for its own connection. */
function guestQualityText(page) {
  return page.cdp.evaluate("document.querySelector('.coop-guest-quality')?.textContent?.trim() ?? null");
}

/** The level shown by the panel's own-link line, whatever the language. */
function ownLinkLevel(page) {
  return page.cdp.evaluate(`(() => {
    const badge = document.querySelector('.coop-own-link .coop-quality');
    if (!badge) return null;
    return ['good', 'fair', 'poor'].find((level) => badge.classList.contains(\`is-\${level}\`)) ?? 'unknown';
  })()`);
}

/** The level of that line, whatever language the page is in. */
function guestQualityLevel(page) {
  return page.cdp.evaluate(`(() => {
    const badge = document.querySelector('.coop-guest-quality');
    if (!badge || !badge.textContent?.trim()) return null;
    return ['good', 'fair', 'poor'].find((level) => badge.classList.contains(\`is-\${level}\`)) ?? 'unknown';
  })()`);
}

/** A real click, so the page gets the user gesture it needs to play sound. */
async function clickAt(page, x, y) {
  await page.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await page.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function closePage(page) {
  page.cdp.close();
  await fetch(`${page.base}/json/close/${page.id}`).catch(() => undefined);
}

async function main() {
  const browserPath = findBrowser();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const profile = await mkdtemp(join(tmpdir(), "litsnow-coop-e2e-"));
  const server = spawn(process.execPath, ["src/server/index.ts"], {
    cwd: resolve(import.meta.dirname, ".."),
    env: { ...process.env, PORT: String(port), SESSION_SECRET: "0123456789abcdef0123456789abcdef" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  server.stdout.on("data", (chunk) => {
    serverLog += chunk;
  });
  server.stderr.on("data", (chunk) => {
    serverLog += chunk;
  });

  const browser = spawn(browserPath, [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });

  let browserUrl = "";
  browser.stderr.on("data", (chunk) => {
    const match = /DevTools listening on (ws:\/\/\S+)/.exec(String(chunk));
    if (match) browserUrl = match[1];
  });

  const cleanup = async () => {
    try {
      browser.kill();
    } catch {}
    try {
      server.kill();
    } catch {}
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  };

  let host;
  let guest;
  let secondGuest;
  let panel;
  try {
    await waitFor(async () => (await fetch(`${base}/api/health`)).ok, START_TIMEOUT_MS, "the server");
    await waitFor(() => browserUrl || false, START_TIMEOUT_MS, "the browser");

    host = await openPage(browserUrl, `${base}/tests/coop-host.html`);
    const code = await waitFor(async () => {
      const value = await host.cdp.evaluate("document.getElementById('code')?.textContent ?? ''");
      return value && value !== "waiting" ? value : false;
    }, START_TIMEOUT_MS, "the host room code");

    guest = await openPage(browserUrl, `${base}/?name=Fast#coop=${code}`);
    await waitFor(
      () => guest.cdp.evaluate("Boolean(document.querySelector('.sv-touch'))"),
      GUEST_TIMEOUT_MS,
      "the guest to see the stream",
    );

    // A controller plugged into the guest: A pressed and the right stick to the side.
    await guest.cdp.evaluate(`(() => {
      const pad = {
        id: "Simulated Controller (STANDARD GAMEPAD)",
        index: 0,
        connected: true,
        mapping: "standard",
        timestamp: 0,
        axes: [0, 0, 0.75, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
      };
      pad.buttons[0] = { pressed: true, touched: true, value: 1 };
      navigator.getGamepads = () => [pad];
      return true;
    })()`);

    const pad = await waitFor(async () => {
      const found = await host.cdp.evaluate(`(() => {
        const pads = [...navigator.getGamepads()].filter((candidate) => candidate && candidate.id.includes("co-op"));
        const pad = pads.find((candidate) => candidate.buttons[0]?.pressed === true);
        if (!pad) return null;
        return { index: pad.index, a: true, axis: pad.axes[2], pads: pads.length };
      })()`);
      return found ?? false;
    }, PAD_TIMEOUT_MS, "the button to reach the host");

    // Browsers may hold the picture until the page gets a click. A person taps
    // the screen once; so does the test.
    let nudged = false;
    const guestVideo = await waitFor(async () => {
      const width = await guest.cdp.evaluate("(() => { const v = document.querySelector('video'); return v ? v.videoWidth : 0; })()");
      if (width > 0) return width;
      if (!nudged) {
        nudged = true;
        await clickAt(guest, 40, 40);
        await guest.cdp.evaluate("document.querySelector('video')?.play().catch(() => undefined)");
      }
      return false;
    }, PAD_TIMEOUT_MS, "a video frame on the guest").catch(() => 0);
    const badge = await guest.cdp.evaluate("document.querySelector('.coop-pad-badge')?.textContent?.trim() ?? null");

    // A second guest in the same room, holding a different button, so each pad
    // can be told apart on the host.
    secondGuest = await openPage(browserUrl, `${base}/?name=Slow#coop=${code}`);
    await waitFor(
      () => secondGuest.cdp.evaluate("Boolean(document.querySelector('.sv-touch'))"),
      GUEST_TIMEOUT_MS,
      "the second guest to see the stream",
    );
    await secondGuest.cdp.evaluate(`(() => {
      const pad = {
        id: "Simulated Controller 2 (STANDARD GAMEPAD)",
        index: 1,
        connected: true,
        mapping: "standard",
        timestamp: 0,
        axes: [-0.5, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
      };
      pad.buttons[1] = { pressed: true, touched: true, value: 1 };
      navigator.getGamepads = () => [pad];
      return true;
    })()`);
    const secondPad = await waitFor(async () => {
      const found = await host.cdp.evaluate(`(() => {
        const pads = [...navigator.getGamepads()].filter((candidate) => candidate && candidate.id.includes("co-op"));
        const pad = pads.find((candidate) => candidate.buttons[1]?.pressed === true);
        if (!pad) return null;
        return { index: pad.index, axis: pad.axes[0], pads: pads.length };
      })()`);
      return found ?? false;
    }, PAD_TIMEOUT_MS, "the second guest's button to reach the host");

    // The test host gives slot 1 a clean report and slot 2 a lossy one, so the
    // two readings must differ. One shared reading would show the same value.
    const guests = await waitFor(async () => {
      const list = await host.cdp.evaluate("window.__hostState?.guests ?? []");
      if (!Array.isArray(list)) return false;
      // A page may rejoin once (React in development), so keep the live ones.
      const live = list.filter((entry) => entry.connected && entry.quality);
      const ready = live.length === 2 && new Set(live.map((entry) => entry.quality)).size === 2;
      return ready ? live : false;
    }, PAD_TIMEOUT_MS, "one good link and one bad link");
    const qualityBySlot = new Map(guests.map((entry) => [entry.slot, entry.quality]));
    const qualityByGuest = new Map(guests.map((entry) => [entry.id, entry.quality]));

    // Each guest reads its own peer: the first gets a lossy report and the
    // second a clean one, so their own badges must differ.
    await patchGuestStats(guest, true);
    await patchGuestStats(secondGuest, false);
    // The badge may already show the real link, so wait for the reading that
    // the patched counters must produce.
    const firstBadge = await waitFor(
      () => guestQualityLevel(guest).then((level) => (level === "poor" ? level : false)),
      PAD_TIMEOUT_MS,
      "the first guest to show a bad link of its own",
    );
    const secondBadge = await waitFor(
      () => guestQualityLevel(secondGuest),
      PAD_TIMEOUT_MS,
      "the second guest's own link quality",
    );
    const firstBadgeText = await guestQualityText(guest);
    const secondBadgeText = await guestQualityText(secondGuest);

    // A link that stays bad long enough must reach the host's screen.
    const slowGuests = await waitFor(async () => {
      const list = await host.cdp.evaluate("window.__hostState?.guests ?? []");
      if (!Array.isArray(list)) return false;
      const marked = list.filter((entry) => entry.connected && entry.slow);
      return marked.length > 0 ? marked : false;
    }, 40_000, "the host to warn about the slow guest");
    const hostState = await host.cdp.evaluate("window.__hostState?.status ?? null");
    // The host reads its own peer connection every few seconds.
    const quality = await waitFor(
      () => host.cdp.evaluate("window.__hostState?.guests?.[0]?.quality ?? null"),
      PAD_TIMEOUT_MS,
      "the link quality of the guest",
    ).catch(() => null);
    const hostErrors = await host.cdp.evaluate("window.__hostErrors ?? []");

    // The first guest leaves: the reading that stays must belong to the other
    // connection, not to the one that is gone.
    const firstGuestId = guests[0].id;
    await closePage(guest);
    guest = null;
    const remaining = await waitFor(async () => {
      const list = await host.cdp.evaluate("window.__hostState?.guests ?? []");
      return Array.isArray(list) && list.length === 1 ? list[0] : false;
    }, PAD_TIMEOUT_MS, "the host to drop the first guest");
    const remainingQuality = await waitFor(
      () => host.cdp.evaluate("window.__hostState?.guests?.[0]?.quality ?? null"),
      PAD_TIMEOUT_MS,
      "the remaining guest to keep a link quality",
    ).catch(() => null);

    // The panel itself, with a made-up session whose numbers the test sets.
    panel = await openPage(browserUrl, `${base}/tests/coop-panel.html`);
    const ownLinkGood = await waitFor(
      () => ownLinkLevel(panel).then((level) => (level ? level : false)),
      30_000,
      "the panel's own-link line",
    );
    const ownLinkLabel = await panel.cdp.evaluate(
      "document.querySelector('.coop-own-link .coop-label')?.textContent?.trim() ?? null",
    );
    // Between good and bad: 70 ms with little loss is the middle band.
    await panel.cdp.evaluate(`(() => {
      const current = window.__panelStore.getSnapshot();
      window.__panelStore.set({ ...current, rttMs: 70, packetLossPercent: 0.5 });
      return true;
    })()`);
    const ownLinkFair = await waitFor(
      () => ownLinkLevel(panel).then((level) => (level === "fair" ? level : false)),
      30_000,
      "the panel's own link to turn weak",
    );
    await panel.cdp.evaluate(`(() => {
      const current = window.__panelStore.getSnapshot();
      window.__panelStore.set({ ...current, rttMs: 140, packetLossPercent: 6 });
      return true;
    })()`);
    const ownLinkPoor = await waitFor(
      () => ownLinkLevel(panel).then((level) => (level === "poor" ? level : false)),
      30_000,
      "the panel to follow the stream numbers",
    );

    const problems = [];
    // The wait above already fails when the line never turns poor.
    if (ownLinkGood !== "good") problems.push(`the panel's own link starts as ${ownLinkGood}, not good`);
    if (ownLinkFair !== "fair") problems.push(`the panel's own link shows ${ownLinkFair}, not fair`);
    if (!ownLinkLabel) problems.push("the panel shows no own-link label");
    if (remaining.id === firstGuestId) problems.push("the host dropped the second guest, not the first");
    if (!remainingQuality) problems.push("the remaining guest lost its link quality");
    const remainingBadge = await guestQualityLevel(secondGuest).catch(() => null);
    if (remainingBadge !== secondBadge) {
      problems.push(`the remaining guest now shows \"${remainingBadge}\", not its own \"${secondBadge}\"`);
    }
    if (remainingQuality !== qualityByGuest.get(remaining.id)) {
      problems.push(
        `the remaining guest shows ${remainingQuality}, not the ${qualityByGuest.get(remaining.id)} it had`,
      );
    }
    // A guest gets one of the free slots after the host's own pad (slot 0). A
    // rejoin can land on another slot, so any of 1 to 3 is correct.
    if (!(pad.index >= 1 && pad.index <= 3)) problems.push(`the guest pad is controller ${pad.index}, outside 1 to 3`);
    if (Math.abs(pad.axis - 0.75) > 0.05) problems.push(`the axis arrived as ${pad.axis}, not 0.75`);
    if (!(guestVideo > 0)) problems.push("the guest never received a video frame");
    if (!badge) problems.push("the guest page did not show the controller badge");
    if (secondPad.pads !== 2) problems.push(`the host sees ${secondPad.pads} guest pads, not 2`);
    if (secondPad.index === pad.index) problems.push(`both guests landed on controller ${pad.index}`);
    if (!(secondPad.index >= 1 && secondPad.index <= 3)) problems.push(`the second guest pad is controller ${secondPad.index}, outside 1 to 3`);
    if (Math.abs(secondPad.axis + 0.5) > 0.05) problems.push(`the second axis arrived as ${secondPad.axis}, not -0.5`);
    const guestIds = guests.map((entry) => entry.id);
    if (new Set(guestIds).size !== 2) problems.push(`the host lists ${JSON.stringify(guestIds)}, not two different guests`);
    const qualityByName = new Map(guests.map((entry) => [entry.name, entry.quality]));
    if (qualityByName.get("Fast") !== "good") problems.push(`guest Fast shows ${qualityByName.get("Fast")}, not good`);
    if (qualityByName.get("Slow") !== "poor") problems.push(`guest Slow shows ${qualityByName.get("Slow")}, not poor`);
    if (firstBadge !== "poor") problems.push(`the first guest shows \"${firstBadge}\", not a bad link`);
    if (secondBadge !== "good") problems.push(`the second guest shows \"${secondBadge}\", not a good link`);
    if (!firstBadgeText || !secondBadgeText) problems.push("a guest quality line has no text");
    if (slowGuests.length !== 1) problems.push(`${slowGuests.length} guests are marked slow, not 1`);
    if (slowGuests[0]?.name !== "Slow") problems.push(`the host warns about ${slowGuests[0]?.name}, not Slow`);
    if (hostState !== "live") problems.push(`the host is ${hostState}, not live`);
    if (!quality) problems.push("the host never reported the link quality of the guest");
    if (hostErrors.length > 0) problems.push(`host errors: ${hostErrors.join(", ")}`);

    console.log(JSON.stringify({
      room: code,
      guestVideoWidth: guestVideo,
      hostState,
      guestQuality: quality,
      guestBadge: badge,
      pad,
      secondPad,
      guests: guests.map((entry) => ({ id: entry.id, name: entry.name, slot: entry.slot, quality: entry.quality })),
      guestBadges: { first: firstBadge, firstText: firstBadgeText, second: secondBadge, secondText: secondBadgeText },
      slowGuests: slowGuests.map((entry) => ({ name: entry.name, slot: entry.slot, quality: entry.quality, slow: entry.slow })),
      remainingGuest: { id: remaining.id, quality: remainingQuality },
      ownLink: { first: ownLinkGood, label: ownLinkLabel, fair: ownLinkFair, afterBadNumbers: ownLinkPoor },
      problems,
    }, null, 2));

    if (problems.length > 0) {
      process.exitCode = 1;
      console.error("Co-op browser test failed.");
    } else {
      console.log("Co-op browser test passed.");
    }
  } catch (error) {
    process.exitCode = 1;
    console.error("Co-op browser test failed:", error.message);
    if (serverLog) console.error(serverLog.split("\n").slice(-15).join("\n"));
  } finally {
    if (host) await closePage(host);
    if (guest) await closePage(guest);
    if (secondGuest) await closePage(secondGuest);
    if (panel) await closePage(panel);
    await cleanup();
  }
}

await main();
