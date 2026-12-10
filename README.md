# OpenNOW Web

OpenNOW Web is a browser-native GeForce NOW client. It reuses the proven catalog, CloudMatch, signaling, input, and WebRTC protocol work from the desktop OpenNOW project without Electron or the native streamer.

The client UI is the official OpenNOW renderer copied from `OpenNOW/opennow-stable/src/renderer/src`, including the original stylesheet, assets, home and library views, settings modal, queue experience, stream loading screens, and in-stream controls. The intentional web-only UI removals are redirect-based sign-in, native-streamer settings, and desktop application updater controls.

## What changed

- QR-code device authorization is the only sign-in flow. There is no redirect-based NVIDIA sign-in.
- The browser only holds an opaque, HMAC-signed session id in an HTTP-only cookie scoped to `/api`, with `SameSite=Strict`, marked `Secure` in production. It carries no credentials and is never visible to page JavaScript.
- Each visitor's profile, QR attempt, NVIDIA tokens, and owned stream ids live on the server, expiring after 30 days. `SESSION_SECRET` signs the id, so a forged or edited cookie can never address someone else's session.
- The server store is a Supabase table (`litsnow_sessions`, through its PostgREST endpoint) when `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set, a Redis REST endpoint when `LITSNOW_REDIS_REST_URL` and `LITSNOW_REDIS_REST_TOKEN` are set, and one JSON file per session under `LITSNOW_SESSION_DIR` (default `.sessions/`) otherwise. A remote store is what keeps sign-ins alive on hosts that discard their disk on every deploy; a mounted persistent volume works too. Every instance must share the same store. `/api/health` reports the deployed commit as `build` and, in `sessions`, the store in use (`supabase`, `redis`, `files` or `memory`), whether it is `durable`, and whether its last self-check passed (`ok`, plus a one-line `error` with the real reason when it did not).
- Game video, audio, keyboard, mouse, and controller input use browser WebRTC. On a touch screen, an on-screen gamepad (two sticks, A/B/X/Y, shoulders, Back/Start) drives a standard-mapping virtual controller through the same `navigator.getGamepads()` path, so nothing changes in the protocol; a physical controller wins when it is connected, and a mouse still gets pointer lock. Settings → Input → Touch Controls picks Automatic (touch screens only), Always or Never; in portrait the layer shows only a rotate hint.
- Local co-op lets one NVIDIA session feed several devices. The host opens the players button during a stream, gets a five-character code, and a phone or a tablet on the same network opens `https://<host>/#coop=CODE`. The screen and the sound travel directly between the two browsers (WebRTC, host candidates only, no STUN), and the guest's on-screen gamepad, or a controller plugged into the guest device, arrives on a data channel as controller 1, 2 or 3. The server only relays the handshake on `/api/coop`, so a guest needs no NVIDIA account; that endpoint limits rooms, open sockets, join attempts and messages per address.
- `npm run test:coop` runs a browser test of the whole path: it starts the server, opens a host page with a canvas as the game screen, joins with the real guest page, gives the guest a simulated controller, and checks that the button and the stick reach the host as controller 1. It needs Chrome or Edge; set `COOP_E2E_BROWSER` to another path. Guests must be on the same network; a browser that hides behind a strict NAT or blocks mDNS cannot connect.
- Region latency is measured from each visitor's browser with bounded HTTPS checks; unreachable regions remain selectable and show a neutral unavailable state.
- NVIDIA signaling is relayed through an ownership-checked same-origin WebSocket.
- Electron updates, native streaming, local media recording, Discord RPC, and desktop window controls are not part of the web app.

## Development

Requires Node.js 22 or newer.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Production

```bash
npm install
npm run build
NODE_ENV=production OPENNOW_ORIGIN=https://your-domain.example SESSION_SECRET=replace-with-at-least-32-random-characters npm start
```

On PowerShell:

```powershell
$env:NODE_ENV = "production"
$env:OPENNOW_ORIGIN = "https://your-domain.example"
$env:SESSION_SECRET = "replace-with-at-least-32-random-characters"
npm start
```

Put the Node server behind a reverse proxy that provides HTTPS and forwards WebSocket upgrades for `/api/signaling`. Browser streaming and microphone access should be served over HTTPS in production.

Important deployment notes:

- Point the session store somewhere durable: `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (see `RENDER.md` for the table), or `LITSNOW_REDIS_REST_URL` + `LITSNOW_REDIS_REST_TOKEN`, or a writable `LITSNOW_SESSION_DIR` on a persistent volume. On an ephemeral filesystem every deploy or cold start forgets all sign-ins; the server says so at boot.
- Use the same strong `SESSION_SECRET` on every server instance; it signs the session id. Rotating it signs everyone out immediately. Keep it in your deployment secret manager, never in source control.
- Set `OPENNOW_ORIGIN` to the exact public origin so signaling WebSocket origin checks are strict. The server also uses it to touch its own `/api/health` every 10 minutes, so a host that stops an idle service (Render's free plan, 15 minutes) never has to boot for the next visitor. `LITSNOW_KEEPALIVE=off` turns that off; `RENDER.md` explains the limits and the external monitor that can wake a stopped instance.
- Set `LITSNOW_ALERT_WEBHOOK` to a Discord, Slack or Google Chat webhook to get a short message when sessions stop being saved, a request fails with 500, or the site cannot reach itself. `/api/health/store` answers 503 while sessions cannot be stored, so any uptime monitor can watch it.
- Do not deploy the Vite development server publicly.

## Checks

```bash
npm run typecheck
npm test
npm run build
```

With the development server running, the isolated-session concurrency check can be run with:

```bash
npm run test:load
```

Set `LOAD_TEST_REQUESTS`, `LOAD_TEST_CONCURRENCY`, or `LOAD_TEST_URL` to change its scope.

Full login, queue, and gameplay validation requires a real NVIDIA/GeForce NOW account. The unauthenticated provider discovery and QR-device authorization start/cancel flow can be tested without entering credentials.
