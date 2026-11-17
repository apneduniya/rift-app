import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Boxes, BoxManager, type BoxProvider, SharedBoxes } from "@rift/box-manager";
import { BoatBoxProvider } from "@rift/box-provider-boat";
import { LocalBoxProvider } from "@rift/box-provider-local";
import {
  CachingKeyProvider,
  DevKeyProvider,
  type KeyProvider,
  KmsKeyProvider,
  type KmsOptions,
  kmsClient,
} from "@rift/crypto";
import type { Database } from "@rift/db";
import { type BoxConfig, type KeyConfig, parseBoxConfig } from "./config.js";
import { DbBoxStore } from "./store.js";

export { browserProviderFromEnv } from "./browser.js";
export { type BoxConfig, BoxConfigError, parseBoxConfig, type WarmConfig } from "./config.js";
export { DbBoxStore } from "./store.js";

/** The box provider a config names. Adding a substrate (Fly.io, own fleet) is one more case. */
export function providerFor(config: Exclude<BoxConfig, { mode: "shared" }>): BoxProvider {
  switch (config.mode) {
    case "local":
      return new LocalBoxProvider({
        root: config.root,
        agentEntry: config.agentEntry,
        ports: config.ports,
      });
    case "boat":
      return new BoatBoxProvider({
        apiKey: config.apiKey,
        ...(config.apiBase ? { baseUrl: config.apiBase } : {}),
        template: config.template,
        // The household box template: its system files are checked and repaired (OT-056).
        householdSystem: true,
        egressHosts: config.egressHosts,
        machineType: config.machineType,
        largeType: config.largeType,
        org: config.org,
        startsPerDay: config.startsPerDay,
        pollMs: config.pollMs,
        agentBundle: agentBundleAt(config.agentBundle),
      });
  }
}

/**
 * The box agent bundle at `path` and its SHA-256 (ADR-0037), read once when the provider is made.
 */
export function agentBundleAt(
  path: string | undefined,
  warn: (message: string) => void = (m) => void process.stderr.write(`${m}\n`),
): { data: Buffer; version: string } | undefined {
  if (!path) return undefined;
  try {
    const data = readFileSync(path);
    if (data.length === 0) throw new Error("empty bundle");
    return { data, version: createHash("sha256").update(data).digest("hex") };
  } catch {
    // A rollback to a tag built before bundles mounts an empty folder: run without in-place
    // updates, as before ADR-0037, and say so once.
    warn(JSON.stringify({ event: "box_agent_bundle_missing", path }));
    return undefined;
  }
}

/** `kms`: credentials for KMS where the default chain has none (the portal on Vercel). */
export function keyProviderFor(keys: KeyConfig, kms: KmsOptions = {}): KeyProvider {
  return "kmsKeyId" in keys
    ? new CachingKeyProvider(new KmsKeyProvider(kmsClient(keys.kmsKeyId, kms), keys.kmsKeyId))
    : new DevKeyProvider(new Uint8Array(Buffer.from(keys.devKey, "hex")));
}

/** The boxes a service (portal, worker) uses, from its environment. */
export function boxesFromEnv(
  db: Database,
  env: Readonly<Record<string, string | undefined>> = process.env,
  kms: KmsOptions = {},
): Boxes {
  const config = parseBoxConfig(env);
  if (config.mode === "shared") return new SharedBoxes(config.shared);
  return new BoxManager({
    provider: providerFor(config),
    store: new DbBoxStore(db, keyProviderFor(config.keys, kms)),
    limits: config.sizing,
    warm: config.warm.policy,
    monthlyBudgetUsd: config.warm.monthlyBudgetUsd,
    ...(config.mode === "local" && config.fallback
      ? { fallback: { ...config.fallback, boxId: null } }
      : {}),
  });
}
