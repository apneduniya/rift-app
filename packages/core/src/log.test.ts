import { describe, expect, it } from "vitest";
import { errorKind, logUserId } from "./log.js";

describe("log fields (ADR-0013)", () => {
  it("hash user ids the same way every time, never the id itself", () => {
    const id = "01a1b2e2-cf5f-7cf3-9eac-f1ef8cbbf76b";
    expect(logUserId(id)).toMatch(/^[0-9a-f]{16}$/);
    expect(logUserId(id)).toBe(logUserId(id));
    expect(logUserId(id)).not.toContain("01a1b2e2");
    expect(logUserId(`${id}x`)).not.toBe(logUserId(id));
  });

  it("keep an error's class and a plain code, never its message", () => {
    const e = Object.assign(new Error("timeout for priya@example.com"), {
      name: "ComposioError",
      code: "TOOL_TIMEOUT",
    });
    expect(errorKind(e)).toBe("ComposioError:TOOL_TIMEOUT");
    expect(errorKind(Object.assign(new Error("x"), { code: "a b" }))).toBe("Error");
    expect(errorKind("nope")).toBe("unknown");
    // @composio/core codes are namespaced.
    const sdk = Object.assign(new Error("x"), {
      name: "ComposioError",
      code: "TS-SDK::TOOL_EXECUTION_ERROR",
    });
    expect(errorKind(sdk)).toBe("ComposioError:TS-SDK::TOOL_EXECUTION_ERROR");
  });
});
