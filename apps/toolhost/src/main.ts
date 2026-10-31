import { schoolFeedKeysFromEnv } from "@rift/crypto";
import { createDatabase } from "@rift/db";
import { ExaWeb, v1Tools } from "@rift/tools";
import { ComposioApps } from "./composio.js";
import { DevFakeApps } from "./dev-apps.js";
import { createToolhost } from "./server.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const { db } = createDatabase(required("DATABASE_URL"));
// Development only: actions on the portal's fake-connected accounts succeed without sending.
const devFakeApps =
  process.env["TOOLHOST_DEV_FAKE_APPS"] === "1" && process.env["RIFT_ENV"] !== "production";
const port = Number(process.env["PORT"] ?? 4700);
// School calendar links (ADR-0024): KMS, or a dev key outside production; unset = off.
const schoolFeedKeys = schoolFeedKeysFromEnv(process.env, process.env["RIFT_ENV"] === "production");
createToolhost({
  db,
  turnTokenKey: required("TURN_TOKEN_KEY"),
  // Parents' own WhatsApp reads (ADR-0030); OWN_WA_READ=0 is the ops kill switch.
  tools: v1Tools({ ownWhatsApp: process.env["OWN_WA_READ"] !== "0" }),
  ...(schoolFeedKeys ? { schoolFeedKeys } : {}),
  // Same switch as the worker's browser VMs (ADR-0025): off, no portal reads are offered.
  browserReads: (process.env["BROWSER_MODE"] ?? "off") !== "off",
  ...(process.env["PAGE_BASE_URL"] ? { pageBaseUrl: process.env["PAGE_BASE_URL"] } : {}),
  ...(process.env["PUBLIC_URL"] ? { portalUrl: process.env["PUBLIC_URL"] } : {}),
  ...(process.env["CONNECT_LINK_KEY"] && process.env["PAGE_BASE_URL"]
    ? {
        connectLinks: {
          baseUrl: process.env["PAGE_BASE_URL"],
          key: process.env["CONNECT_LINK_KEY"],
        },
      }
    : {}),
  ...(process.env["PORTAL_ACTION_KEY"]
    ? { portalActionKey: process.env["PORTAL_ACTION_KEY"] }
    : {}),
  ...(process.env["EXA_API_KEY"] ? { web: new ExaWeb(process.env["EXA_API_KEY"]) } : {}),
  ...(process.env["COMPOSIO_API_KEY"]
    ? { apps: ComposioApps.withKey(process.env["COMPOSIO_API_KEY"], db) }
    : devFakeApps
      ? { apps: new DevFakeApps(db) }
      : {}),
}).listen(port, () => {
  process.stdout.write(`toolhost listening on :${port}\n`);
});
