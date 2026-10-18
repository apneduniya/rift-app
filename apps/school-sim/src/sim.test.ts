import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SchoolSim, startSchoolSim } from "./index.js";

let sim: SchoolSim;
beforeAll(async () => {
  sim = await startSchoolSim();
});
afterAll(() => sim.close());

async function signIn(username: string, password: string) {
  const login = await fetch(`${sim.vleUrl}/login`);
  const href = /href="([^"]+)"/.exec(await login.text())?.[1]?.replace(/&amp;/g, "&") ?? "";
  const back = new URL(href).searchParams.get("return") ?? "";
  return fetch(`${sim.idpUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ return: back, username, password }).toString(),
  });
}

describe("school sim", () => {
  it("signs in with MIMS and lists the student's work", async () => {
    const r = await signIn("aarav_k@students.example.edu.sg", "Fake-Sim-Pass-1");
    const callback = r.headers.get("location") ?? "";
    expect(callback).toContain(`${sim.vleUrl}/auth/callback?ticket=`);
    const cb = await fetch(callback, { redirect: "manual" });
    const sid = cb.headers.get("set-cookie")?.split(";")[0] ?? "";
    const page = await (
      await fetch(`${sim.vleUrl}/assignments`, { headers: { cookie: sid } })
    ).text();
    expect(page).toContain("Science worksheet: Magnets");
    expect(sim.signIns()).toEqual({ "aarav_k@students.example.edu.sg": 1 });
  });

  it("refuses a wrong password and parks Singpass accounts until the phone approves", async () => {
    expect(
      (await signIn("aarav_k@students.example.edu.sg", "nope")).headers.get("location"),
    ).toContain("error=1");
    const r = await signIn("mira_k@students.example.edu.sg", "Fake-Sim-Pass-2");
    expect(r.headers.get("location")).toMatch(/^\/singpass\?req=/);
    const [p] = sim.pending();
    expect(p?.kind).toBe("singpass");
    expect(sim.approve(p?.id ?? "")).toBe(true);
    const done = await fetch(`${sim.idpUrl}${r.headers.get("location")}`, { redirect: "manual" });
    expect(done.headers.get("location")).toContain("/auth/callback?ticket=");
  });
});
