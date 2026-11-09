import { SharedBoxes } from "@rift/box-manager";
import { describe, expect, it } from "vitest";
import { BoxConfigError, parseBoxConfig } from "./config.js";
import { boxesFromEnv } from "./index.js";

const DEV_KEY = "ab".repeat(32);
const shared = {
  BOX_AGENT_URL: "http://127.0.0.1:4900",
  BOX_AGENT_TOKEN: "t".repeat(48),
  BOX_WORKSPACE_ROOT: "/repo/.box-dev",
};

describe("box configuration", () => {
  it("keeps the old single-box setup working (shared when only BOX_AGENT_URL is set)", () => {
    expect(parseBoxConfig(shared)).toEqual({
      mode: "shared",
      shared: {
        url: "http://127.0.0.1:4900",
        token: shared.BOX_AGENT_TOKEN,
        workspaceRoot: "/repo/.box-dev",
      },
    });
    expect(boxesFromEnv({} as never, shared)).toBeInstanceOf(SharedBoxes);
  });

  it("local mode: per-household boxes, the shared box only as the development fallback", () => {
    const local = {
      ...shared,
      BOX_MODE: "local",
      BOX_LOCAL_ROOT: "/repo/.box-dev/boxes",
      BOX_AGENT_ENTRY: "/repo/apps/box/dist/main.js",
      BOX_LOCAL_PORTS: "4910-4920",
      BOX_SECRET_DEV_KEY: DEV_KEY,
    };
    expect(parseBoxConfig(local)).toMatchObject({
      mode: "local",
      ports: { from: 4910, to: 4920 },
      fallback: { url: "http://127.0.0.1:4900" },
      keys: { devKey: DEV_KEY },
    });
    expect(parseBoxConfig({ ...local, BOX_DEV_FALLBACK: "0" })).toMatchObject({ fallback: null });
    expect(() => parseBoxConfig({ ...local, BOX_LOCAL_ROOT: "relative" })).toThrow(/absolute/);
    expect(() => parseBoxConfig({ ...local, BOX_SECRET_DEV_KEY: undefined })).toThrow(
      BoxConfigError,
    );
  });

  it("production runs on Boat with KMS-wrapped box secrets only", () => {
    expect(() => parseBoxConfig({ ...shared, RIFT_ENV: "production" })).toThrow(/BOX_MODE=boat/);
    const boat = {
      RIFT_ENV: "production",
      BOX_MODE: "boat",
      BOAT_API_KEY: "boat_not_real",
      BOAT_TEMPLATE: "rift-box-v1",
    };
    expect(() => parseBoxConfig({ ...boat, BOX_SECRET_DEV_KEY: DEV_KEY })).toThrow(/KMS/);
    expect(parseBoxConfig({ ...boat, BOX_SECRET_KMS_KEY_ID: "alias/rift-boxes" })).toMatchObject({
      mode: "boat",
      // Dynamic sizing by default: no fixed type, `large` never silently becomes `xlarge`.
      machineType: undefined,
      largeType: "large",
      sizing: { min: "small", max: "standard" },
      keys: { kmsKeyId: "alias/rift-boxes" },
    });
    expect(() => parseBoxConfig({ ...boat, BOAT_TEMPLATE: undefined })).toThrow(/BOAT_TEMPLATE/);
  });

  it("reads the template's extra egress hosts, plain hostnames only (OT-056)", () => {
    const boat = {
      BOX_MODE: "boat",
      BOAT_API_KEY: "boat_not_real",
      BOAT_TEMPLATE: "rift-box-v1",
      BOX_SECRET_DEV_KEY: DEV_KEY,
    };
    expect(parseBoxConfig(boat)).toMatchObject({ egressHosts: [] });
    expect(
      parseBoxConfig({ ...boat, BOAT_EGRESS_HOSTS: " tools.example.test, b.example.test " }),
    ).toMatchObject({ egressHosts: ["tools.example.test", "b.example.test"] });
    expect(() => parseBoxConfig({ ...boat, BOAT_EGRESS_HOSTS: "a.test;reboot" })).toThrow();
  });

  it("reads the sizing caps and the deprecated fixed Boat type", () => {
    const boat = {
      BOX_MODE: "boat",
      BOAT_API_KEY: "boat_not_real",
      BOAT_TEMPLATE: "rift-box-v1",
      BOX_SECRET_DEV_KEY: DEV_KEY,
    };
    expect(
      parseBoxConfig({
        ...boat,
        BOX_MIN_CLASS: "standard",
        BOX_MAX_CLASS: "standard",
        BOAT_MACHINE_TYPE: "default",
        BOAT_LARGE_TYPE: "xlarge",
      }),
    ).toMatchObject({
      sizing: { min: "standard", max: "standard" },
      machineType: "default",
      largeType: "xlarge",
    });
    expect(() =>
      parseBoxConfig({ ...boat, BOX_MIN_CLASS: "large", BOX_MAX_CLASS: "small" }),
    ).toThrow(/BOX_MIN_CLASS/);
    expect(() => parseBoxConfig({ ...boat, BOX_MAX_CLASS: "xlarge" })).toThrow(BoxConfigError);
  });

  it("reads the warm window, the budget and Boat's limits, with defaults inside the cost model", () => {
    const boat = {
      BOX_MODE: "boat",
      BOAT_API_KEY: "boat_not_real",
      BOAT_TEMPLATE: "rift-box-v1",
      BOX_SECRET_DEV_KEY: DEV_KEY,
    };
    expect(parseBoxConfig(boat)).toMatchObject({
      warm: {
        policy: { activeMs: 10 * 60_000, quietMs: 2 * 60_000, nightMs: 60_000, nightFrom: 22 },
        monthlyBudgetUsd: 20,
      },
      startsPerDay: 200,
      pollMs: 500,
    });
    expect(
      parseBoxConfig({
        ...boat,
        BOX_WARM_ACTIVE_MIN: "15",
        BOX_WARM_QUIET_MIN: "3",
        BOX_WARM_NIGHT_MIN: "0.5",
        BOX_WARM_NIGHT_HOURS: "23-6",
        BOX_MONTHLY_BUDGET_USD: "0",
        BOAT_STARTS_PER_DAY: "840",
      }),
    ).toMatchObject({
      warm: {
        policy: { activeMs: 15 * 60_000, quietMs: 3 * 60_000, nightMs: 30_000, nightTo: 6 },
        monthlyBudgetUsd: undefined,
      },
      startsPerDay: 840,
    });
    // Longer than Boat's 30-minute safety stop would silently cut the window.
    expect(() => parseBoxConfig({ ...boat, BOX_WARM_ACTIVE_MIN: "45" })).toThrow(BoxConfigError);
    expect(() => parseBoxConfig({ ...boat, BOX_WARM_NIGHT_HOURS: "25-6" })).toThrow(BoxConfigError);
    expect(() => parseBoxConfig({ ...boat, BOAT_POLL_MS: "100" })).toThrow(BoxConfigError);
  });

  it("never echoes secret values in configuration errors", () => {
    const err = (() => {
      try {
        parseBoxConfig({ BOX_MODE: "local", BOX_SECRET_DEV_KEY: "not-hex-secret-value" });
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(err?.message).not.toContain("not-hex-secret-value");
  });
});
