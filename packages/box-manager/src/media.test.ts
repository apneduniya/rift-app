import { describe, expect, it } from "vitest";
import type { BoxEndpoint } from "./endpoint.js";
import { BoxMediaError, transcribeInBox, uploadToBox } from "./media.js";

const box: BoxEndpoint = {
  boxId: "b1",
  url: "https://box.example.test/base",
  token: "t".repeat(32),
  query: { _token: "route" },
  workspaceRoot: "/home/user/workspace",
};
const file = { folder: "members/u1", name: "m1.ogg" };

describe("box media client (ADR-0014)", () => {
  it("uploads the raw file with the box token and route secret", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const f = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return Response.json({ path: "inbox/m1.ogg", bytes: 3 });
    }) as unknown as typeof fetch;
    const out = await uploadToBox(
      box,
      { ...file, mimeType: "audio/ogg", data: new Uint8Array([1, 2, 3]) },
      { fetch: f },
    );
    expect(out).toEqual({ path: "inbox/m1.ogg", bytes: 3 });
    const url = new URL(seen?.url ?? "");
    expect(url.pathname).toBe("/base/media/upload");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      _token: "route",
      folder: "members/u1",
      name: "m1.ogg",
    });
    const headers = (seen?.init.headers ?? {}) as Record<string, string>;
    expect(headers["x-rift-box-token"]).toBe(box.token);
  });

  it("raises on a refused upload", async () => {
    const f = (async () => new Response("no", { status: 413 })) as unknown as typeof fetch;
    await expect(
      uploadToBox(box, { ...file, mimeType: "audio/ogg", data: new Uint8Array(1) }, { fetch: f }),
    ).rejects.toBeInstanceOf(BoxMediaError);
  });

  it("reads the one result out of the NDJSON stream", async () => {
    const body = [
      { type: "queued", ahead: 1 },
      { type: "working" },
      { type: "result", status: "ok", text: "hi", language: "ta", seconds: 4 },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n");
    const f = (async () => new Response(body)) as unknown as typeof fetch;
    expect(await transcribeInBox(box, file, { fetch: f })).toEqual({
      status: "ok",
      text: "hi",
      language: "ta",
      seconds: 4,
    });
  });

  it("treats a broken stream, an error status or a network failure as failed", async () => {
    const cut = (async () =>
      new Response(JSON.stringify({ type: "queued" }))) as unknown as typeof fetch;
    expect(await transcribeInBox(box, file, { fetch: cut })).toEqual({ status: "failed" });
    const bad = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    expect(await transcribeInBox(box, file, { fetch: bad })).toEqual({ status: "failed" });
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await transcribeInBox(box, file, { fetch: down })).toEqual({ status: "failed" });
  });
});
