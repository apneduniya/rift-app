import { describe, expect, it } from "vitest";
import { detectSecrets, luhn, nricValid } from "./detect.js";
import { portalOrigin } from "./platforms.js";
import { PortalItemSchema } from "./protocol.js";
import { SecretLeak, SecretRedactor } from "./redact.js";
import {
  type FormClaims,
  signCheckToken,
  signFormToken,
  signTaskToken,
  usernameHint,
  verifyCheckToken,
  verifyFormToken,
  verifyTaskToken,
} from "./tokens.js";

const KEY = "k".repeat(32);
const OTHER = "o".repeat(32);
const id = (n: number) => `0192f000-0000-7000-8000-${String(n).padStart(12, "0")}`;

describe("pasted secrets (ADR-0017)", () => {
  it.each([
    [
      "Aarav's SLS password is Tiger#2026",
      "password",
      "Aarav's SLS password is [hidden: password]",
    ],
    ["login: aarav.k, pw: Sunflower99", "password", "login: aarav.k, pw: [hidden: password]"],
    ["the OTP is 482913", "code", "the OTP is [hidden: code]"],
    [
      "The code they sent me is 482913, it says OTP valid for 5 minutes",
      "code",
      "The code they sent me is [hidden: code], it says OTP valid for 5 minutes",
    ],
    ["482913 is my OTP", "code", "[hidden: code] is my OTP"],
    ["card 4242 4242 4242 4242 exp 12/28", "card", "card [hidden: card number] exp 12/28"],
    ["my NRIC S1234567D", "nric", "my NRIC [hidden: ID number]"],
    ["key sk-proj-abcdefghijklmnopqrstuvwx", "key", "key [hidden: key]"],
  ])("hides %j", (text, kind, redacted) => {
    const d = detectSecrets(text);
    expect(d.hits.map((h) => h.kind)).toContain(kind);
    expect(d.redacted).toBe(redacted);
  });

  it.each([
    "Maths WA2 is on Tue 3 Nov",
    "Call me at 4pm, room 1234",
    "order 4242 4242 4242 4241",
    "S1234567A is not a valid NRIC",
    "What's the password policy at school?",
    "Class 4B is in room 201",
    "PE on 12 Nov, bring the kit",
    "The Zoom passcode is in the email",
    "Our postal code 048622",
    "PIN code 560001, Bengaluru",
    "zip code 94107",
    "Our postal code is 310145 and the class PIN on the letter is 2468.",
    "The class code for Friday's lesson is P5K",
  ])("leaves %j alone", (text) => {
    expect(detectSecrets(text)).toEqual({ hits: [], redacted: text });
  });

  it("checks Luhn and NRIC checksums", () => {
    expect(luhn("4242424242424242")).toBe(true);
    expect(luhn("4242424242424241")).toBe(false);
    expect(nricValid("S1234567D")).toBe(true);
    expect(nricValid("T1234567J")).toBe(true);
    expect(nricValid("S1234567A")).toBe(false);
  });
});

describe("redaction (ADR-0018 §3)", () => {
  it("blocks a secret in any common encoding, and masks it", () => {
    const r = new SecretRedactor();
    r.add("Tiger#2026 pw");
    for (const leak of [
      "you typed Tiger#2026 pw",
      "q=Tiger%232026%20pw",
      JSON.stringify({ t: 'x "Tiger#2026 pw"' }),
      Buffer.from("Tiger#2026 pw").toString("base64"),
      "TIGER#2026 PW",
    ])
      expect(() => r.assertClean(leak)).toThrow(SecretLeak);
    expect(r.assertClean({ title: "Science worksheet" })).toEqual({ title: "Science worksheet" });
    expect(r.redact("pw=Tiger#2026 pw.")).toBe("pw=[redacted].");
    r.clear();
    expect(r.contains("Tiger#2026 pw")).toBe(false);
  });
});

describe("tokens", () => {
  const claims: FormClaims = {
    userId: id(1),
    householdId: id(2),
    memberId: id(3),
    platform: "mims",
    origin: "https://vle.learning.moe.edu.sg",
    label: "MIMS",
    itemId: id(4),
    nonce: id(5),
    useBy: "parents",
    returnTo: "/start/school",
  };

  it("verifies form tokens, and refuses expired, forged and task tokens", async () => {
    const now = Date.now();
    const t = await signFormToken(claims, KEY, now);
    expect(await verifyFormToken(t, KEY, now)).toEqual(claims);
    await expect(verifyFormToken(t, KEY, now + 11 * 60_000)).rejects.toThrow();
    await expect(verifyFormToken(t, OTHER, now)).rejects.toThrow();
    const task = await signTaskToken(
      { taskId: id(6), itemId: id(4), origin: claims.origin },
      KEY,
      now,
    );
    await expect(verifyFormToken(task, KEY, now)).rejects.toThrow();
    await expect(verifyTaskToken(t, KEY, now)).rejects.toThrow();
    expect(await verifyTaskToken(task, KEY, now)).toMatchObject({ taskId: id(6) });
  });

  it("keeps check tokens apart from form tokens", async () => {
    const now = Date.now();
    const check = await signCheckToken({ userId: id(1), checkId: id(7), taskId: id(6) }, KEY, now);
    expect(await verifyCheckToken(check, KEY, now)).toEqual({
      userId: id(1),
      checkId: id(7),
      taskId: id(6),
    });
    await expect(verifyFormToken(check, KEY, now)).rejects.toThrow();
    await expect(
      verifyCheckToken(await signFormToken(claims, KEY, now), KEY, now),
    ).rejects.toThrow();
    await expect(verifyCheckToken(check, KEY, now + 11 * 60_000)).rejects.toThrow();
  });

  it("refuses a return path outside the fixed set", async () => {
    await expect(
      signFormToken({ ...claims, returnTo: "https://evil.example.com" as "/vault" }, KEY),
    ).rejects.toThrow();
  });

  it("hints a username with at most two characters", () => {
    expect(usernameHint("aarav_k@students.edu.sg")).toBe("aa•••@students.edu.sg");
    expect(usernameHint("x")).toBe("x•••");
  });
});

describe("other portals and portal output", () => {
  it("binds another portal to one exact https origin", () => {
    expect(portalOrigin("toddle.app/login?x=1")).toBe("https://toddle.app");
    expect(portalOrigin("https://SAS.ManageBac.com/student")).toBe("https://sas.managebac.com");
    for (const bad of [
      "http://example.com",
      "https://localhost",
      "https://10.0.0.1",
      "https://u:p@example.com",
      "nonsense",
    ])
      expect(portalOrigin(bad)).toBeNull();
  });

  it("keeps portal text short and plain", () => {
    const parsed = PortalItemSchema.parse({
      kind: "assignment",
      title: `  Essay\n\n${"x".repeat(400)}`,
      subject: null,
      dueAt: "2026-11-02T15:59:00.000Z",
      status: "due",
      grade: null,
      sourceLabel: "SLS",
      externalId: "sls:1",
    });
    expect(parsed.title).toHaveLength(200);
    expect(parsed.title.startsWith("Essay x")).toBe(true);
  });
});
