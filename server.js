import http from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const ROOT = dirname(fileURLToPath(import.meta.url));

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;
const DEFAULT_DOWNLOAD_BYTES = 8 * 1024 * 1024;
const MAX_ACTIVE_DOWNLOADS = 24;

// Random (incompressible) data, so proxies can't compress the test stream and inflate the speed.
const CHUNK = randomBytes(256 * 1024);

// Only these paths serve files. Source code, package.json and .git are never exposed.
const PAGES = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"]
]);

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join("; ");

let activeDownloads = 0;

function json(res, status, data, extraHeaders = {}) {
  if (res.headersSent) return;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function methodNotAllowed(res, allow) {
  json(res, 405, { ok: false, error: "Method not allowed" }, { Allow: allow });
}

function* chunks(totalBytes) {
  let remaining = totalBytes;
  while (remaining > 0) {
    const size = Math.min(remaining, CHUNK.length);
    yield size === CHUNK.length ? CHUNK : CHUNK.subarray(0, size);
    remaining -= size;
  }
}

async function handle(req, res) {
  let pathname;
  let searchParams;
  try {
    const url = new URL(req.url || "/", "http://localhost");
    pathname = url.pathname;
    searchParams = url.searchParams;
  } catch {
    return json(res, 400, { ok: false, error: "Invalid URL" });
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, { Allow: "GET, HEAD, POST, OPTIONS" });
    return res.end();
  }

  if (pathname === "/health" || pathname === "/api/health") {
    if (req.method !== "GET" && req.method !== "HEAD") return methodNotAllowed(res, "GET, HEAD");
    return json(res, 200, { ok: true, service: "echo-netmeter", time: Date.now() });
  }

  if (pathname === "/api/ping") {
    if (req.method !== "GET" && req.method !== "HEAD") return methodNotAllowed(res, "GET, HEAD");
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": "2"
    });
    return res.end(req.method === "HEAD" ? undefined : "{}");
  }

  if (pathname === "/api/download") {
    if (req.method !== "GET") return methodNotAllowed(res, "GET");

    if (activeDownloads >= MAX_ACTIVE_DOWNLOADS) {
      return json(res, 429, { ok: false, error: "Server is busy, try again in a moment" }, { "Retry-After": "2" });
    }

    const requested = Number(searchParams.get("bytes") || DEFAULT_DOWNLOAD_BYTES);
    const bytes = Number.isFinite(requested)
      ? Math.min(Math.max(Math.floor(requested), 1024), MAX_DOWNLOAD_BYTES)
      : DEFAULT_DOWNLOAD_BYTES;

    activeDownloads++;
    res.once("close", () => { activeDownloads--; });

    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes),
      "Content-Encoding": "identity",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });

    // pipeline handles back-pressure and a client that disconnects mid-download.
    await pipeline(Readable.from(chunks(bytes), { objectMode: false }), res).catch(() => {});
    return;
  }

  if (pathname === "/api/upload") {
    if (req.method !== "POST") return methodNotAllowed(res, "POST");

    const declared = Number(req.headers["content-length"] || 0);
    if (declared > MAX_UPLOAD_BYTES) {
      req.resume();
      return json(res, 413, { ok: false, error: "Upload is too large" });
    }

    let received = 0;
    let tooLarge = false;
    req.on("data", chunk => {
      received += chunk.length;
      if (received > MAX_UPLOAD_BYTES) tooLarge = true;
      if (received > MAX_UPLOAD_BYTES * 2) req.destroy();
    });
    req.on("end", () => {
      if (tooLarge) return json(res, 413, { ok: false, error: "Upload is too large" });
      return json(res, 200, { ok: true, bytes: received });
    });
    req.on("error", () => {
      json(res, 400, { ok: false, error: "Upload interrupted" });
    });
    return;
  }

  if (pathname === "/favicon.ico") {
    res.writeHead(204, { "Cache-Control": "public, max-age=86400" });
    return res.end();
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Method not allowed");
  }

  const file = PAGES.get(pathname);
  if (!file) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Not found");
  }

  const data = await readFile(join(ROOT, file));
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(data.length),
    "Cache-Control": "no-cache",
    "Content-Security-Policy": CSP,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff"
  });
  return res.end(req.method === "HEAD" ? undefined : data);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error("Request failed:", req.method, req.url, error);
    if (!res.headersSent) json(res, 500, { ok: false, error: "Internal server error" });
    else res.destroy();
  });
});

// Keep-alive must be longer than the proxy's idle timeout, otherwise the proxy
// can reuse a connection Node has already closed and the user sees a 502.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
// Uploads on slow links need time to finish.
server.requestTimeout = 120_000;

server.on("error", error => {
  console.error("HTTP server error:", error);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log("ECHO NETMETER listening on " + HOST + ":" + PORT + " (PORT env: " + (process.env.PORT || "not set, using default") + ")");
});

function shutdown(signal) {
  console.log(signal + " received, shutting down");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

process.on("unhandledRejection", error => {
  console.error("Unhandled rejection:", error);
});
process.on("uncaughtException", error => {
  console.error("Uncaught exception:", error);
  process.exit(1);
});
