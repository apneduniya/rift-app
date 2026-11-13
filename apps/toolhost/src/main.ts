import { boxesFromEnv, browserProviderFromEnv } from "@rift/box-runtime";
import { schoolFeedKeysFromEnv } from "@rift/crypto";
import { createDatabase } from "@rift/db";
import { ExaWeb, v1Tools } from "@rift/tools";
import { ComposioApps } from "./composio.js";
import { BrowserSessions } from "./browse.js";
import { connectLinksFromEnv } from "./connect-links.js";
import { boxReviewer } from "./reviewer.js";
import { DevFakeApps } from "./dev-apps.js";
import { createToolhost } from "./server.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const { db } = createDatabase(required("DATABASE_URL"));
const connectLinks = connectLinksFromEnv(process.env);
// Development only: actions on the portal's fake-connected accounts succeed without sending.
const devFakeApps =
  process.env["TOOLHOST_DEV_FAKE_APPS"] === "1" && process.env["RIFT_ENV"] !== "production";
const port = Number(process.env["PORT"] ?? 4700);
// School calendar links (ADR-0024): KMS, or a dev key outside production; unset = off.
const schoolFeedKeys = schoolFeedKeysFromEnv(process.env, process.env["RIFT_ENV"] === "production");
// Otie's browser for bookings (ADR-0033): browser VMs through the same provider settings as the
// worker's school reads, under their own switch (BROWSE_MODE), so one can be on without the other.
const browseProvider = browserProviderFromEnv({
  ...process.env,
  BROWSER_MODE: process.env["BROWSE_MODE"] ?? "off",
  // Local runners: their own ports, apart from the worker's.
  BROWSER_LOCAL_PORTS: process.env["BROWSE_LOCAL_PORTS"] ?? "4870-4889",
});
const browse = browseProvider
  ? new BrowserSessions({
      db,
      provider: browseProvider,
      dailyLimit: Number(process.env["BROWSE_DAILY_LIMIT"] ?? 20),
      maxLive: Number(process.env["BROWSE_MAX_LIVE"] ?? 4),
      log: (line) => process.stdout.write(`${line}\n`),
    }).start()
  : null;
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
  ...(connectLinks ? { connectLinks } : {}),
  ...(process.env["PORTAL_ACTION_KEY"]
    ? { portalActionKey: process.env["PORTAL_ACTION_KEY"] }
    : {}),
  ...(process.env["EXA_API_KEY"] ? { web: new ExaWeb(process.env["EXA_API_KEY"]) } : {}),
  ...(browse ? { browse } : {}),
  // Browser auto mode (ADR-0036): off unless BROWSER_AUTO=1; the reviewer runs in the person's
  // own box, found through the same box settings as the worker's turns.
  ...(process.env["BROWSER_AUTO"] === "1"
    ? { reviewer: boxReviewer({ db, boxes: boxesFromEnv(db) }) }
    : {}),
  ...(process.env["COMPOSIO_API_KEY"]
    ? { apps: ComposioApps.withKey(process.env["COMPOSIO_API_KEY"], db) }
    : devFakeApps
      ? { apps: new DevFakeApps(db) }
      : {}),
}).listen(port, () => {
  process.stdout.write(`toolhost listening on :${port}\n`);
});
