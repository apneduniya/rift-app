import type { WAMessage } from "baileys";
import { describe, expect, it } from "vitest";
import type { InboundEvent } from "../types.js";
import { type InboundPolicy, OPEN_POLICY, postFilter, preFilter } from "./inbound-filter.js";

// +999 is an unassigned country code: never a real person (AGENTS.md).
const ME = "+99900000001";
const FRIEND = "+99900000002";
const GROUP = "120363000000000001@g.us";
const NOW = 1_790_000_000;

const ALLOWLIST: InboundPolicy = {
  allowedSenders: new Set([ME]),
  allowedGroups: new Set([GROUP]),
};

const raw = (key: Partial<WAMessage["key"]>, ts: number | null = NOW): WAMessage => ({
  key: { remoteJid: "99900000001@s.whatsapp.net", id: "M1", fromMe: false, ...key },
  ...(ts === null ? {} : { messageTimestamp: ts }),
  message: { conversation: "hi" },
});

const event = (o: Partial<InboundEvent> = {}): InboundEvent => ({
  channel: "whatsapp",
  shard: 0,
  messageId: "M1",
  from: ME,
  fromKind: "phone",
  addressedToRift: true,
  text: "hi",
  media: [],
  forwarded: false,
  receivedAt: new Date(NOW * 1000),
  ...o,
});

describe("preFilter (raw message)", () => {
  it("drops own messages in every mode", () => {
    expect(preFilter(raw({ fromMe: true }), NOW, OPEN_POLICY)).toBe("from_me");
    expect(preFilter(raw({ fromMe: true }), NOW, ALLOWLIST)).toBe("from_me");
  });

  it("drops anything older than the connect time, or without a timestamp", () => {
    expect(preFilter(raw({}, NOW - 1), NOW, OPEN_POLICY)).toBe("stale");
    expect(preFilter(raw({}, null), NOW, OPEN_POLICY)).toBe("stale");
    expect(preFilter(raw({}, NOW), NOW, OPEN_POLICY)).toBeNull();
  });

  it("drops groups not on the group allowlist in allowlist mode only", () => {
    const other = raw({ remoteJid: "120363000000000009@g.us" });
    expect(preFilter(other, NOW, ALLOWLIST)).toBe("group_not_allowed");
    expect(preFilter(raw({ remoteJid: GROUP }), NOW, ALLOWLIST)).toBeNull();
    expect(preFilter(other, NOW, OPEN_POLICY)).toBeNull();
  });
});

describe("postFilter (normalised event)", () => {
  it("passes everyone in open mode", () => {
    expect(postFilter(event({ from: FRIEND }), OPEN_POLICY)).toBeNull();
  });

  it("passes only allowlisted senders", () => {
    expect(postFilter(event(), ALLOWLIST)).toBeNull();
    expect(postFilter(event({ from: FRIEND }), ALLOWLIST)).toBe("sender_not_allowed");
  });

  it("drops unresolved LID senders, which can never match a phone number", () => {
    expect(postFilter(event({ from: "900000000000002@lid", fromKind: "lid" }), ALLOWLIST)).toBe(
      "sender_not_allowed",
    );
  });

  it("needs both an allowed group and an allowed sender in groups", () => {
    expect(postFilter(event({ groupId: GROUP }), ALLOWLIST)).toBeNull();
    expect(postFilter(event({ groupId: GROUP, from: FRIEND }), ALLOWLIST)).toBe(
      "sender_not_allowed",
    );
    expect(postFilter(event({ groupId: "120363000000000009@g.us" }), ALLOWLIST)).toBe(
      "group_not_allowed",
    );
  });
});
