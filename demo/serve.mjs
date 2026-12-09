import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PORT = Number(process.env.PORT ?? 4173);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const server = createServer((req, res) => {
  const rawUrl = (req.url ?? "/").split("?")[0] ?? "/";
  const mapped = rawUrl === "/" ? "/demo/index.html" : rawUrl;
  const rel = normalize(mapped).replace(/^(\.\.[/\\])+/, "");
  const fullPath = join(ROOT, rel);

  if (!fullPath.startsWith(ROOT + sep) || !existsSync(fullPath)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  const ext = extname(fullPath).toLowerCase();
  res.writeHead(200, { "content-type": MIME[ext] ?? "application/octet-stream" });
  res.end(readFileSync(fullPath));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Interactive 2D/2.5D isovist demo running at http://127.0.0.1:${PORT}/`);
  console.log("Press Ctrl+C to stop.");
});
