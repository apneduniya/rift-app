import { describe, expect, it } from "vitest";
import {
  type BoxNeed,
  type BoxUsage,
  chooseBoxClass,
  nextUsage,
  type SizingSignals,
} from "./sizing.js";

const GB = 1024 ** 3;
const quiet: SizingSignals = {
  signedInMembers: 1,
  activeTurns: 0,
  routinesDue: 0,
  pendingTranscriptions: 0,
};
const ran = (over: Partial<BoxUsage>): BoxUsage => ({
  class: "small",
  peakMemoryBytes: 1 * GB,
  oomKills: 0,
  oomStreak: 0,
  at: new Date(0),
  ...over,
});

describe("chooseBoxClass (dynamic sizing, ADR-0016 2026-10-18)", () => {
  const cases: Array<{
    name: string;
    need?: BoxNeed;
    signals?: Partial<SizingSignals>;
    usage?: BoxUsage | null;
    want: [string, string];
  }> = [
    { name: "plain chat starts small", want: ["small", "chat"] },
    { name: "a sign-in starts small", need: { work: "sign_in" }, want: ["small", "chat"] },
    { name: "a routine starts small", need: { work: "routine" }, want: ["small", "chat"] },
    {
      name: "a voice note to hand over starts standard",
      need: { work: "transcription" },
      want: ["standard", "transcription"],
    },
    {
      name: "a voice note queued in the household starts standard",
      signals: { pendingTranscriptions: 1 },
      want: ["standard", "transcription"],
    },
    {
      name: "a long job starts standard",
      need: { work: "long_job" },
      want: ["standard", "long_job"],
    },
    { name: "explicit standard", need: { needs: "standard" }, want: ["standard", "needs"] },
    { name: "explicit large", need: { needs: "large" }, want: ["large", "needs"] },
    {
      name: "last peak above 60% of small",
      usage: ran({ peakMemoryBytes: 2.5 * GB }),
      want: ["standard", "peak_memory"],
    },
    {
      name: "last peak below 60% of small, even if it ran standard",
      usage: ran({ class: "standard", peakMemoryBytes: 2.3 * GB }),
      want: ["small", "chat"],
    },
    { name: "an OOM kill on small", usage: ran({ oomKills: 1 }), want: ["standard", "oom"] },
    {
      name: "one OOM run on standard stays standard",
      usage: ran({ class: "standard", oomKills: 1, oomStreak: 1 }),
      want: ["standard", "oom"],
    },
    {
      name: "repeated OOM on standard goes large",
      usage: ran({ class: "standard", oomKills: 2, oomStreak: 2 }),
      want: ["large", "repeated_oom"],
    },
    {
      name: "a busy household with several sign-ins",
      signals: { signedInMembers: 3, activeTurns: 1, routinesDue: 1 },
      want: ["standard", "busy_household"],
    },
    {
      name: "several sign-ins, nothing in flight",
      signals: { signedInMembers: 4 },
      want: ["small", "chat"],
    },
    {
      name: "one active turn is still chat",
      signals: { signedInMembers: 3, activeTurns: 1 },
      want: ["small", "chat"],
    },
  ];
  for (const c of cases)
    it(c.name, () => {
      const d = chooseBoxClass({
        need: c.need,
        signals: { ...quiet, ...c.signals },
        usage: c.usage ?? null,
      });
      expect([d.class, d.reason]).toEqual(c.want);
    });

  it("clamps to BOX_MIN_CLASS and BOX_MAX_CLASS", () => {
    const input = { signals: quiet, usage: null };
    expect(chooseBoxClass(input, { min: "standard", max: "large" })).toEqual({
      class: "standard",
      reason: "min_class",
    });
    expect(
      chooseBoxClass({ ...input, need: { needs: "large" } }, { min: "small", max: "standard" }),
    ).toEqual({ class: "standard", reason: "max_class" });
  });
});

describe("nextUsage", () => {
  const at = new Date(1);
  it("extends the OOM streak only for runs at standard or above", () => {
    const one = nextUsage(null, { class: "standard", peakMemoryBytes: 7 * GB, oomKills: 1, at });
    expect(one.oomStreak).toBe(1);
    const two = nextUsage(one, { class: "standard", peakMemoryBytes: 7 * GB, oomKills: 3, at });
    expect(two.oomStreak).toBe(2);
    expect(nextUsage(two, { class: "small", peakMemoryBytes: GB, oomKills: 1, at }).oomStreak).toBe(
      2,
    );
    expect(nextUsage(two, { class: "large", peakMemoryBytes: GB, oomKills: 0, at }).oomStreak).toBe(
      0,
    );
  });
});
