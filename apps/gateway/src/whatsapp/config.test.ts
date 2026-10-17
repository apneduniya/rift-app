import { OutboundPacer } from "@rift/channels";
import type { Database } from "@rift/db";
import { describe, expect, it, vi } from "vitest";
import { createAdapter } from "../adapters.js";
import { allowlistedOnly, whatsAppPolicyFromEnv, WhatsAppConfigError } from "./config.js";
import { LiveWhatsAppAdapter } from "./live-adapter.js";

// +999 is an unassigned country code: never a real person (AGENTS.md).
const ME = "+99900000001";
const FRIEND = "+99900000002";
const GROUP = "120363000000000001@g.us";
const DEV_KEY = "00".repeat(32);

describe("whatsAppPolicyFromEnv", () => {
  it("refuses to start without an allowlist or WA_OPEN=1", () => {
    expect(() => whatsAppPolicyFromEnv({})).toThrow(WhatsAppConfigError);
    expect(() => whatsAppPolicyFromEnv({ WA_ALLOWED_SENDERS: " , " })).toThrow(/WA_OPEN=1/);
    expect(() => whatsAppPolicyFromEnv({ WA_OPEN: "true" })).toThrow(WhatsAppConfigError);
  });

  it("opens only on an explicit WA_OPEN=1", () => {
    const { policy, open } = whatsAppPolicyFromEnv({ WA_OPEN: "1" });
    expect(open).toBe(true);
    expect(policy.allowedSenders).toBeNull();
  });

  it("parses the allowlist, ignoring spacing inside numbers", () => {
    const { policy, open } = whatsAppPolicyFromEnv({
      WA_ALLOWED_SENDERS: `+999 0000 0001, ${FRIEND}`,
      WA_ALLOWED_GROUPS: GROUP,
      WA_OPEN: "1",
    });
    expect(open).toBe(false);
    expect([...(policy.allowedSenders ?? [])]).toEqual([ME, FRIEND]);
    expect([...policy.allowedGroups]).toEqual([GROUP]);
  });

  it("rejects malformed entries without echoing them", () => {
    let message = "";
    try {
      whatsAppPolicyFromEnv({ WA_ALLOWED_SENDERS: `${ME},99900000003` });
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/1 entry that/);
    expect(message).not.toMatch(/9990000000/);
    expect(() =>
      whatsAppPolicyFromEnv({ WA_ALLOWED_SENDERS: ME, WA_ALLOWED_GROUPS: "family" }),
    ).toThrow(/WA_ALLOWED_GROUPS/);
  });
});

describe("allowlistedOnly (outbound defence in depth)", () => {
  const policy = whatsAppPolicyFromEnv({ WA_ALLOWED_SENDERS: ME, WA_ALLOWED_GROUPS: GROUP }).policy;
  const replyFirst = vi.fn(() => Promise.resolve({ allowed: true as const }));
  const gate = allowlistedOnly(policy, replyFirst);

  it("refuses targets off the allowlist before asking reply-first", async () => {
    await expect(gate({ channel: "whatsapp", shard: 0, to: FRIEND })).resolves.toEqual({
      allowed: false,
      reason: "not_allowlisted",
    });
    expect(replyFirst).not.toHaveBeenCalled();
  });

  it("still applies reply-first to allowlisted targets", async () => {
    await gate({ channel: "whatsapp", shard: 0, to: ME });
    await gate({ channel: "whatsapp", shard: 0, to: GROUP, groupId: GROUP });
    expect(replyFirst).toHaveBeenCalledTimes(2);
  });
});

const input = (env: Record<string, string>) => ({
  driver: "baileys",
  shard: 0,
  db: {} as Database,
  canMessage: () => Promise.resolve({ allowed: true as const }),
  pacer: new OutboundPacer({ perMinute: 1, burst: 1, jitterMs: [0, 0] }),
  log: () => undefined,
  onMembership: () => undefined,
  lease: {
    held: false,
    tryAcquire: () => Promise.resolve(false),
    release: () => Promise.resolve(),
    onLost: () => undefined,
  },
  onLeaseLost: () => undefined,
  env,
});

describe("createAdapter with WA_DRIVER=baileys", () => {
  it("refuses to start without an allowlist", () => {
    expect(() => createAdapter(input({ WA_AUTH_DEV_KEY: DEV_KEY }))).toThrow(/WA_ALLOWED_SENDERS/);
  });

  it("needs an auth encryption key", () => {
    expect(() => createAdapter(input({ WA_ALLOWED_SENDERS: ME }))).toThrow(/WA_AUTH_DEV_KEY/);
    expect(() =>
      createAdapter(
        input({ WA_ALLOWED_SENDERS: ME, WA_AUTH_DEV_KEY: DEV_KEY, NODE_ENV: "production" }),
      ),
    ).toThrow(/WA_AUTH_KMS_KEY_ID/);
  });

  it("refuses to run without the shard lease", () => {
    const { lease: _lease, ...noLease } = input({
      WA_ALLOWED_SENDERS: ME,
      WA_AUTH_DEV_KEY: DEV_KEY,
    });
    expect(() => createAdapter(noLease)).toThrow(/lease/);
  });

  it("builds the live adapter in allowlist mode", () => {
    const adapter = createAdapter(input({ WA_ALLOWED_SENDERS: ME, WA_AUTH_DEV_KEY: DEV_KEY }));
    expect(adapter).toBeInstanceOf(LiveWhatsAppAdapter);
  });
});
