import { describe, expect, it } from "vitest";
import { MemoryWatch, type MemorySample, sampleMemory } from "./metrics.js";

const KB = 1024;
const proc = (files: Record<string, string>) => (path: string) => files[path] ?? null;

describe("box memory (dynamic sizing)", () => {
  it("reads machine-wide memory from /proc: used is total minus available", () => {
    const s = sampleMemory(
      proc({
        "/proc/meminfo":
          "MemTotal:        4000000 kB\nMemFree:          100000 kB\nMemAvailable:    3000000 kB\n",
        "/proc/pressure/memory":
          "some avg10=1.50 avg60=0.20 avg300=0.00 total=1\nfull avg10=0.00\n",
        "/proc/vmstat": "nr_free_pages 1\noom_kill 2\n",
      }),
    );
    expect(s).toEqual({
      totalBytes: 4_000_000 * KB,
      usedBytes: 1_000_000 * KB,
      pressure: 1.5,
      oomKills: 2,
    });
  });

  it("falls back to the OS figures without /proc (macOS development)", () => {
    const s = sampleMemory(proc({}));
    expect(s.totalBytes).toBeGreaterThan(0);
    expect(s.usedBytes).toBeGreaterThanOrEqual(0);
    expect(s).toMatchObject({ pressure: null, oomKills: null });
  });

  it("keeps the peak since start and reports OOM kills", () => {
    const samples: MemorySample[] = [
      { totalBytes: 100, usedBytes: 10, pressure: 0, oomKills: 0 },
      { totalBytes: 100, usedBytes: 70, pressure: 12, oomKills: 1 },
      { totalBytes: 100, usedBytes: 20, pressure: 1, oomKills: 1 },
    ];
    let i = 0;
    let t = 0;
    const watch = new MemoryWatch(
      () => samples[Math.min(i++, samples.length - 1)] as MemorySample,
      () => t,
    );
    watch.tick();
    t = 61_000;
    expect(watch.read()).toEqual({
      uptimeSeconds: 61,
      memory: { totalBytes: 100, usedBytes: 20, peakUsedBytes: 70, peakPressure: 12 },
      oomKills: 1,
    });
  });
});
