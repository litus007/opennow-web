import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import express from "express";

import { alerts } from "./alerts";
import { registerApi } from "./api";
import { apiRateLimitFromEnv, createApiRateLimit } from "./apiRateLimit";
import { errorPayload, httpStatusForError } from "./errorHandler";
import { attachCoopBridge } from "./coopBridge";
import { attachSignalingBridge } from "./signalingBridge";
import { keepAliveFromEnv, startKeepAlive } from "./keepAlive";
import { cacheManager } from "./services/cacheManager";
import { cookieSessionMiddleware } from "./sessionStore";

const app = express();
const server = createServer(app);
const port = Number(process.env.PORT ?? 3000);

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
// Before the session store: a flood must not reach the database or NVIDIA.
app.use("/api", createApiRateLimit(apiRateLimitFromEnv()));
app.use("/api", cookieSessionMiddleware);
app.use((request, response, next) => {
  response.setHeader("Referrer-Policy", "same-origin");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Permissions-Policy", "microphone=(self), fullscreen=(self), camera=()");
  if (process.env.NODE_ENV === "production") {
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https: ws: wss:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
    );
  }
  if (request.path.startsWith("/api/")) response.setHeader("Cache-Control", "no-store");
  next();
});
app.use((request, _response, next) => {
  if (request.method !== "GET" && request.path.startsWith("/api/") && request.header("x-opennow-client") !== "web") {
    next(Object.assign(new Error("Invalid same-origin request."), { statusCode: 403 }));
    return;
  }
  next();
});

registerApi(app);
attachSignalingBridge(server);
attachCoopBridge(server);
// Each bridge ignores paths it does not own; close every other upgrade.
server.on("upgrade", (request, socket) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (path === "/api/signaling" || path === "/api/coop") return;
  socket.destroy();
});

if (process.env.NODE_ENV === "production") {
  const staticDir = resolve("dist");
  app.use(express.static(staticDir, { index: false, maxAge: "1h" }));
  app.use(async (request, response, next) => {
    if (request.method !== "GET") {
      next();
      return;
    }
    if (request.path.startsWith("/api/")) {
      response.status(404).json({ error: "Not found." });
      return;
    }
    // res.sendFile() answers 404 under Bun, so read the shell directly.
    response.type("html").send(await readFile(resolve(staticDir, "index.html")));
  });
} else {
  const { createServer: createViteServer } = await import("vite");
  const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
  app.use(vite.middlewares);
}

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  const status = httpStatusForError(error);
  if (status >= 500) {
    console.error("[Server]", error);
    const reason = error instanceof Error ? error.message : String(error);
    alerts.send("server", `A request failed with ${status}: ${reason.slice(0, 200)}`);
  }
  response.status(status).json(errorPayload(error));
});

await cacheManager.initialize();
server.listen(port, () => {
  console.log(`Litsnow Web is running at http://localhost:${port}`);
  // On a host that stops an idle service, keep it awake while this process runs.
  const keepAlive = keepAliveFromEnv();
  if (keepAlive) startKeepAlive(keepAlive);
});
