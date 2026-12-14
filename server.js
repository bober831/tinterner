import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const PORT = Number(process.env.PORT) || 3000;
const ROOT = process.cwd();
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url || "/", "http://localhost");
  } catch {
    return json(res, 400, { ok: false, error: "Invalid URL" });
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    });
    return res.end();
  }

  if (url.pathname === "/health" || url.pathname === "/api/health") {
    return json(res, 200, { ok: true, service: "echo-netmeter", time: Date.now() });
  }

  if (url.pathname === "/api/ping") {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return json(res, 405, { ok: false, error: "Method not allowed" });
    }
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": "2"
    });
    return res.end(req.method === "HEAD" ? undefined : "{}");
  }

  if (url.pathname === "/api/download") {
    if (req.method !== "GET") return json(res, 405, { ok: false, error: "Method not allowed" });
    const requested = Number(url.searchParams.get("bytes") || 8_000_000);
    const bytes = Number.isFinite(requested)
      ? Math.min(Math.max(Math.floor(requested), 1024), 40_000_000)
      : 8_000_000;

    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });

    const chunk = Buffer.alloc(256 * 1024);
    let remaining = bytes;
    while (remaining > 0 && !res.destroyed) {
      const part = remaining >= chunk.length ? chunk : chunk.subarray(0, remaining);
      if (!res.write(part)) {
        await new Promise(resolveDrain => {
          res.once("drain", resolveDrain);
          res.once("close", resolveDrain);
        });
      }
      remaining -= part.length;
    }
    if (!res.destroyed) res.end();
    return;
  }

  if (url.pathname === "/api/upload") {
    if (req.method !== "POST") return json(res, 405, { ok: false, error: "Method not allowed" });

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
    });
    req.on("end", () => {
      if (tooLarge) return json(res, 413, { ok: false, error: "Upload is too large" });
      return json(res, 200, { ok: true, bytes: received });
    });
    req.on("error", () => {
      if (!res.headersSent) json(res, 400, { ok: false, error: "Upload interrupted" });
    });
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Allow": "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Method not allowed");
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  } catch {
    res.writeHead(400);
    return res.end("Bad request");
  }

  const filePath = resolve(ROOT, "." + pathname);
  const rel = filePath.slice(ROOT.length);
  if (filePath !== ROOT && (rel.startsWith(sep + "..") || rel === sep + "..")) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  try {
    const data = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME[extname(filePath).toLowerCase()] || "application/octet-stream",
      "Content-Length": String(data.length),
      "Cache-Control": filePath.endsWith("index.html") ? "no-cache" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff"
    });
    return res.end(req.method === "HEAD" ? undefined : data);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Not found");
    }
    console.error("Static file error:", error);
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Internal server error");
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 5_000;

server.listen(PORT, "0.0.0.0", () => {
  console.log("ECHO NETMETER listening on port " + PORT);
});

server.on("error", error => {
  console.error("HTTP server error:", error);
  process.exitCode = 1;
});
