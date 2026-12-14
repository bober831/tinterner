import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const PORT = Number(process.env.PORT || 3000);
const ROOT = process.cwd();
const MIME = {".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",".json":"application/json; charset=utf-8",".svg":"image/svg+xml"};

const server = http.createServer(async (req,res) => {
  const url = new URL(req.url, "http://localhost");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  if (url.pathname === "/api/ping") {
    res.writeHead(200, {"Content-Type":"application/json","Cache-Control":"no-store"});
    return res.end(JSON.stringify({ok:true,time:Date.now()}));
  }
  if (url.pathname === "/api/download") {
    const bytes = Math.min(Math.max(Number(url.searchParams.get("bytes") || 8_000_000), 1024), 40_000_000);
    res.writeHead(200, {"Content-Type":"application/octet-stream","Content-Length":bytes,"Cache-Control":"no-store"});
    const chunk = Buffer.alloc(256 * 1024);
    let left = bytes;
    while (left > 0) {
      const part = left >= chunk.length ? chunk : chunk.subarray(0,left);
      if (!res.write(part)) await new Promise(resolve => res.once("drain",resolve));
      left -= part.length;
    }
    return res.end();
  }
  if (url.pathname === "/api/upload" && req.method === "POST") {
    let bytes = 0;
    req.on("data", chunk => { bytes += chunk.length; });
    req.on("end", () => {
      res.writeHead(200, {"Content-Type":"application/json","Cache-Control":"no-store"});
      res.end(JSON.stringify({ok:true,bytes}));
    });
    return;
  }
  let pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const safe = normalize(pathname).replace(/^([.][.][/\\\\])+/, "");
  try {
    const data = await readFile(join(ROOT, safe));
    res.writeHead(200, {"Content-Type":MIME[extname(safe)] || "application/octet-stream","Cache-Control":"no-cache"});
    res.end(data);
  } catch {
    res.writeHead(404, {"Content-Type":"text/plain; charset=utf-8"});
    res.end("Not found");
  }
});
server.listen(PORT, "0.0.0.0", () => console.log("ECHO NETMETER listening on " + PORT));