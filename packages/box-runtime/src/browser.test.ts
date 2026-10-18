import { BoatBoxProvider } from "@rift/box-provider-boat";
import { LocalBoxProvider } from "@rift/box-provider-local";
import { describe, expect, it } from "vitest";
import { browserProviderFromEnv } from "./browser.js";
import { BoxConfigError } from "./config.js";

describe("browser VM configuration (ADR-0025)", () => {
  it("is off unless asked for", () => {
    expect(browserProviderFromEnv({})).toBeNull();
  });

  it("local runs a runner process per task; Boat needs its own template", () => {
    expect(
      browserProviderFromEnv({
        BROWSER_MODE: "local",
        BROWSER_LOCAL_ROOT: "/repo/.box-dev/browser",
        BROWSER_RUNNER_ENTRY: "/repo/apps/browser/dist/main.js",
      }),
    ).toBeInstanceOf(LocalBoxProvider);
    expect(() => browserProviderFromEnv({ BROWSER_MODE: "local" })).toThrow(BoxConfigError);
    expect(() => browserProviderFromEnv({ BROWSER_MODE: "boat", BOAT_API_KEY: "k" })).toThrow(
      /BROWSER_BOAT_TEMPLATE/,
    );
    expect(
      browserProviderFromEnv({
        BROWSER_MODE: "boat",
        BOAT_API_KEY: "k",
        BROWSER_BOAT_TEMPLATE: "otie-browser-v1",
      }),
    ).toBeInstanceOf(BoatBoxProvider);
  });

  it("refuses local browsers in production", () => {
    expect(() =>
      browserProviderFromEnv({
        RIFT_ENV: "production",
        BROWSER_MODE: "local",
        BROWSER_LOCAL_ROOT: "/a",
        BROWSER_RUNNER_ENTRY: "/b",
      }),
    ).toThrow(/Boat/);
  });
});
