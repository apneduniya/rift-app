import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SimData } from "../shared/model.js";

/**
 * Where state lives: `<dataDir>/state.json` plus `<dataDir>/media/<id>`, or memory only when
 * `dataDir` is null (tests). The data dir is gitignored and holds fictional data only.
 */
export class SimStore {
  private readonly memMedia = new Map<string, Buffer>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private latest: (() => SimData) | undefined;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string | null) {}

  async reset(): Promise<void> {
    if (this.dataDir) await rm(this.dataDir, { recursive: true, force: true });
    this.memMedia.clear();
  }

  async load(): Promise<SimData | null> {
    if (!this.dataDir) return null;
    try {
      const data = JSON.parse(await readFile(join(this.dataDir, "state.json"), "utf8")) as SimData;
      return data.version === 1 ? data : null;
    } catch {
      return null;
    }
  }

  /** Debounced save; call on every change. */
  schedule(snapshot: () => SimData): void {
    if (!this.dataDir) return;
    this.latest = snapshot;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, 150);
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const dir = this.dataDir;
    const snapshot = this.latest;
    if (!dir || !snapshot) return;
    this.latest = undefined;
    const json = JSON.stringify(snapshot());
    this.writing = this.writing.then(async () => {
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, "state.json.tmp");
      await writeFile(tmp, json);
      await rename(tmp, join(dir, "state.json"));
    });
    await this.writing;
  }

  async putMedia(id: string, data: Buffer): Promise<void> {
    if (!this.dataDir) {
      this.memMedia.set(id, data);
      return;
    }
    await mkdir(join(this.dataDir, "media"), { recursive: true });
    await writeFile(join(this.dataDir, "media", id), data);
  }

  async getMedia(id: string): Promise<Buffer | null> {
    if (!/^[\w-]+$/.test(id)) return null;
    if (!this.dataDir) return this.memMedia.get(id) ?? null;
    try {
      return await readFile(join(this.dataDir, "media", id));
    } catch {
      return null;
    }
  }
}
