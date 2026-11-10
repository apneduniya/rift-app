import { describe, expect, it } from "vitest";
import { TurnState } from "./turn-state.js";

describe("TurnState", () => {
  it("keeps a chat's search links across turns while it's active, then drops them (OT-009)", () => {
    let t = 0;
    const s = new TurnState(15 * 60_000, () => t, 30 * 60_000);
    s.searchedUrls("chat-1").add("cafe.example.com/menu");
    t += 20 * 60_000;
    expect(s.searchedUrls("chat-1").has("cafe.example.com/menu")).toBe(true);
    expect(s.searchedUrls("chat-2").size).toBe(0);
    t += 31 * 60_000;
    expect(s.searchedUrls("chat-1").size).toBe(0);
  });

  it("keeps receipts per turn", () => {
    const s = new TurnState();
    s.receipts("turn-1").push("Saved: x");
    expect(s.receipts("turn-1")).toEqual(["Saved: x"]);
    expect(s.receipts("turn-2")).toEqual([]);
  });
});
