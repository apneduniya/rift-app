import { describe, expect, it } from "vitest";
import { optKeyword } from "./opt-out.js";

describe("optKeyword (OT-002)", () => {
  it("knows a clear STOP in its usual forms", () => {
    for (const t of [
      "STOP",
      "stop",
      " Stop. ",
      "stop!",
      "Please stop",
      "unsubscribe",
      "block me",
      "opt out",
      "stop messaging me",
      "Stop sending me messages",
      "don’t message me",
      "do not message me again",
      "band karo",
      "message mat karo",
      "बंद करो",
    ])
      expect(optKeyword(t), t).toBe("stop");
  });

  it("knows START", () => {
    for (const t of ["START", "start", "Unstop", "resume", "opt in", "start again", "शुरू करो"])
      expect(optKeyword(t), t).toBe("start");
  });

  it("leaves everything else to its own handling", () => {
    for (const t of [
      "stop summaries",
      "can you stop the 7am reminder?",
      "stop the timer",
      "cancel",
      "don't message Arjun",
      "start a list for groceries",
      "bus stop near school",
      // Bare words that also answer a question ("block 4–5pm?", "send this note?").
      "block",
      "mat bhejo",
      "मत भेजो",
      "बंद",
    ])
      expect(optKeyword(t), t).toBeNull();
  });
});
