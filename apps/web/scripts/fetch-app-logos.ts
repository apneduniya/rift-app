/**
 * Downloads each catalog app's current logo from its Composio toolkit into public/logos/apps/,
 * so the portal never loads third-party images at render time. Re-run when the catalog changes:
 *
 *   COMPOSIO_API_KEY=… node apps/web/scripts/fetch-app-logos.ts
 *
 * The key is read from the environment only and is never printed.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Composio } from "@composio/core";
import { APP_CATALOG } from "../lib/apps.ts";

const apiKey = process.env["COMPOSIO_API_KEY"];
if (!apiKey) {
  process.stderr.write("Set COMPOSIO_API_KEY to fetch logos.\n");
  process.exit(1);
}

const out = join(dirname(fileURLToPath(import.meta.url)), "../public/logos/apps");
await mkdir(out, { recursive: true });
const composio = new Composio({ apiKey });

const EXT: Record<string, string> = {
  "image/svg+xml": "svg",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

for (const app of APP_CATALOG) {
  if (!app.toolkit) continue;
  const toolkit = await composio.toolkits.get(app.toolkit);
  const url = toolkit.meta?.logo;
  if (!url) {
    process.stderr.write(`${app.id}: no logo in toolkit ${app.toolkit}\n`);
    continue;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${app.id}: logo download failed (${res.status})`);
  const type = res.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  const ext = EXT[type] ?? (url.split("?")[0]?.split(".").pop() || "svg");
  const file = join(out, `${app.id}.${ext}`);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
  process.stdout.write(`${app.id} → public/logos/apps/${app.id}.${ext}\n`);
}
