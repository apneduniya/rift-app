import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

/** Serves the built UI; unknown paths fall back to index.html (single-page app). */
export async function serveStatic(
  root: string,
  pathname: string,
  res: ServerResponse,
): Promise<void> {
  const rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "");
  const file = join(root, rel || "index.html");
  const inside = file === root || file.startsWith(root.endsWith(sep) ? root : root + sep);
  let path = inside ? file : join(root, "index.html");
  let data: Buffer;
  try {
    data = await readFile(path);
  } catch {
    path = join(root, "index.html");
    try {
      data = await readFile(path);
    } catch {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("UI not built. Run `pnpm --filter @rift/wa-sim dev` or `start`.");
      return;
    }
  }
  res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
  res.end(data);
}
