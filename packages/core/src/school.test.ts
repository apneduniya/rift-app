import { describe, expect, it } from "vitest";
import {
  childKeys,
  childSlug,
  findFeedUrls,
  gmailSchoolQuery,
  kindFromText,
  mergeSchoolItems,
  normaliseFeedUrl,
  SCHOOL_NEXT,
  type SchoolEntry,
  schoolMailMatch,
  schoolNewSince,
  schoolSections,
  senderDomain,
} from "./school.js";

const ZONE = "Asia/Singapore";

describe("normaliseFeedUrl", () => {
  it("turns webcal into https and keeps the token", () => {
    expect(normaliseFeedUrl(" webcal://school.example.org/ical/abc123.ics ")).toEqual({
      ok: true,
      url: "https://school.example.org/ical/abc123.ics",
      host: "school.example.org",
    });
    expect(normaliseFeedUrl("webcals://x.example.com/c.ics#frag")).toMatchObject({
      ok: true,
      url: "https://x.example.com/c.ics",
    });
  });

  it.each([
    ["http://school.example.org/c.ics", "https_only"],
    ["ftp://school.example.org/c.ics", "https_only"],
    ["https://user:pw@school.example.org/c.ics", "has_login"],
    ["https://school.example.org:8443/c.ics", "port"],
    ["https://127.0.0.1/c.ics", "host"],
    ["https://[::1]/c.ics", "host"],
    ["https://localhost/c.ics", "host"],
    ["https://printer.local/c.ics", "host"],
    ["not a link", "not_a_link"],
    ["", "not_a_link"],
  ])("refuses %s", (raw, reason) => {
    expect(normaliseFeedUrl(raw)).toEqual({ ok: false, reason });
  });

  it("finds links in a message, trimming trailing punctuation", () => {
    expect(
      findFeedUrls(
        "Here's Aarav's calendar: webcal://cal.example.com/feed.ics, and http://bad.example.com.",
      ),
    ).toEqual(["https://cal.example.com/feed.ics"]);
  });
});

describe("schoolMailMatch", () => {
  it("matches platforms by sender domain", () => {
    expect(
      schoolMailMatch({
        from: "Google Classroom <no-reply@classroom.google.com>",
        subject: "Weekly summary for Aarav",
      }),
    ).toEqual({ platform: "classroom", label: "Google Classroom email" });
    expect(
      schoolMailMatch({ from: "notifications@eu.managebac.com", subject: "Hi" })?.platform,
    ).toBe("managebac");
    expect(schoolMailMatch({ from: "x@app.seesaw.me", subject: "New post" })?.platform).toBe(
      "seesaw",
    );
  });

  it("needs the name for Parents Gateway, else treats MOE mail as school mail", () => {
    expect(
      schoolMailMatch({ from: "noreply@pg.moe.gov.sg", subject: "Parents Gateway: Zoo trip" })
        ?.platform,
    ).toBe("parents_gateway");
    expect(
      schoolMailMatch({ from: "office@greenridge.moe.edu.sg", subject: "Term 4 letter" })?.label,
    ).toBe("School email");
  });

  it("matches by subject only when it is clearly about school", () => {
    expect(
      schoolMailMatch({ from: "news@school-tool.example", subject: "Class 3B newsletter" })
        ?.platform,
    ).toBe("school");
    expect(schoolMailMatch({ from: "deals@shop.example", subject: "Back to school sale" })).toBe(
      null,
    );
    expect(schoolMailMatch({ from: "a@evil-classroom.google.com.example", subject: "x" })).toBe(
      null,
    );
  });

  it("reads the sender's domain", () => {
    expect(senderDomain("A <B@Classroom.Google.com>")).toBe("classroom.google.com");
    expect(senderDomain("nobody")).toBe(null);
  });

  it("builds one Gmail query over every rule", () => {
    const q = gmailSchoolQuery(14);
    expect(q).toContain("newer_than:14d");
    expect(q).toContain("from:classroom.google.com");
    expect(q).toContain("from:toddleapp.com");
  });
});

describe("children in URLs", () => {
  it("uses the first name, or the id when two share it", () => {
    expect(childSlug("Aarav Tan")).toBe("aarav");
    expect(childSlug("Zoë")).toBe("zoe");
    const keys = childKeys([
      { id: "11111111-1111-7111-8111-111111111111", name: "Ana Lim" },
      { id: "22222222-2222-7222-8222-222222222222", name: "Ana Tan" },
      { id: "33333333-3333-7333-8333-333333333333", name: "Ethan" },
    ]);
    expect([...keys.values()]).toEqual([
      "11111111-1111-7111-8111-111111111111",
      "22222222-2222-7222-8222-222222222222",
      "ethan",
    ]);
  });

  it("allows only slugs and ids after school-", () => {
    expect(SCHOOL_NEXT.test("school-aarav")).toBe(true);
    expect(SCHOOL_NEXT.test("school-11111111-1111-7111-8111-111111111111")).toBe(true);
    expect(SCHOOL_NEXT.test("school-../x")).toBe(false);
    expect(SCHOOL_NEXT.test("school-//evil.example")).toBe(false);
  });
});

const now = new Date("2026-11-02T02:00:00Z"); // Mon 2 Nov, 10am in Singapore
const entry = (over: Partial<SchoolEntry>): SchoolEntry => ({
  id: over.id ?? "i1",
  childMemberId: "aarav",
  kind: "assignment",
  title: "English essay",
  subject: null,
  dueAt: new Date("2026-11-05T15:59:00Z"),
  allDay: false,
  status: "due",
  grade: null,
  signIn: null,
  sourceKind: "calendar",
  sourceLabel: "ManageBac calendar",
  sourceLink: null,
  seenAt: new Date("2026-11-02T01:55:00Z"),
  stale: false,
  ...over,
});

describe("mergeSchoolItems", () => {
  it("shows the same work once, with every source, the most specific kind and done first", () => {
    const merged = mergeSchoolItems(
      [
        entry({ id: "a", kind: "event", status: null }),
        entry({
          id: "b",
          title: "English Essay!",
          sourceKind: "mail",
          sourceLabel: "Google Classroom email",
          status: "done",
          dueAt: new Date("2026-11-05T09:00:00Z"),
        }),
        entry({ id: "c", title: "Maths WA2", kind: "test" }),
      ],
      ZONE,
    );
    expect(merged).toHaveLength(2);
    const essay = merged.find((m) => m.ids.includes("a"));
    expect(essay?.ids).toEqual(["a", "b"]);
    expect(essay?.kind).toBe("assignment");
    expect(essay?.status).toBe("done");
    expect(essay?.sources.map((s) => s.label)).toEqual([
      "ManageBac calendar",
      "Google Classroom email",
    ]);
  });

  it("keeps different days apart", () => {
    const merged = mergeSchoolItems(
      [entry({ id: "a" }), entry({ id: "b", dueAt: new Date("2026-11-12T02:00:00Z") })],
      ZONE,
    );
    expect(merged).toHaveLength(2);
  });
});

const ids = (xs: { ids: string[] }[]) => xs.flatMap((x) => x.ids);

describe("schoolSections", () => {
  it("groups due, late, tests, forms, grades and announcements", () => {
    const merged = mergeSchoolItems(
      [
        entry({ id: "due" }),
        entry({ id: "far", title: "Project", dueAt: new Date("2026-11-20T02:00:00Z") }),
        entry({
          id: "late",
          title: "Science worksheet",
          status: "late",
          dueAt: new Date("2026-11-01T02:00:00Z"),
        }),
        entry({
          id: "past",
          title: "Old homework",
          status: "due",
          dueAt: new Date("2026-10-30T02:00:00Z"),
        }),
        entry({
          id: "test",
          title: "Maths WA2",
          kind: "test",
          status: null,
          dueAt: new Date("2026-11-03T01:00:00Z"),
        }),
        entry({
          id: "form",
          title: "Zoo trip consent",
          kind: "form",
          status: null,
          signIn: "Parents Gateway",
          dueAt: null,
        }),
        entry({
          id: "grade",
          title: "Maths WA1",
          kind: "grade",
          status: null,
          grade: "18 / 25",
          dueAt: null,
        }),
        entry({
          id: "ann",
          title: "PTM on the 23rd",
          kind: "announcement",
          status: null,
          dueAt: new Date("2026-11-10T02:00:00Z"),
        }),
      ],
      ZONE,
    );
    const s = schoolSections(merged, now, ZONE);
    expect(ids(s.dueThisWeek)).toEqual(["due"]);
    expect(ids(s.late)).toEqual(["late"]);
    expect(ids(s.tests)).toEqual(["test"]);
    expect(ids(s.forms)).toEqual(["form"]);
    expect(ids(s.grades)).toEqual(["grade"]);
    expect(ids(s.announcements)).toEqual(["ann"]);
    expect(s.done).toEqual([]);
  });

  it("keeps work a source marked done from the last week and this week, apart from due", () => {
    const merged = mergeSchoolItems(
      [
        entry({ id: "due" }),
        entry({
          id: "handed",
          title: "Chinese composition",
          status: "done",
          dueAt: new Date("2026-10-31T02:00:00Z"),
        }),
        entry({
          id: "soon",
          title: "Art folder",
          status: "done",
          dueAt: new Date("2026-11-04T02:00:00Z"),
        }),
        entry({
          id: "old",
          title: "Old essay",
          status: "done",
          dueAt: new Date("2026-10-20T02:00:00Z"),
        }),
      ],
      ZONE,
    );
    const s = schoolSections(merged, now, ZONE);
    expect(ids(s.done)).toEqual(["handed", "soon"]);
    expect(ids(s.dueThisWeek)).toEqual(["due"]);
    expect(ids(s.late)).toEqual([]);
  });
});

const at = (h: number) => new Date(now.getTime() - h * 3_600_000);

describe("first seen and new", () => {
  it("keeps the earliest first-seen time of a merged item", () => {
    const [m] = mergeSchoolItems(
      [
        entry({ id: "mail", firstSeenAt: at(5) }),
        entry({ id: "cal", sourceLabel: "calendar", firstSeenAt: at(30) }),
        entry({ id: "portal", sourceLabel: "SLS" }),
      ],
      ZONE,
    );
    expect(m?.firstSeenAt).toEqual(at(30));
  });

  it("marks what arrived in the last day, never the page's first read", () => {
    // Everything arrived in one read an hour ago: nothing is new.
    const first = schoolNewSince([at(1), at(1.1)], now);
    expect([at(1), at(1.1)].some((d) => !first || d > first)).toBe(false);
    // A page read for days: new means the last 24 hours.
    expect(schoolNewSince([at(100), at(2)], now)).toEqual(at(24));
    // A page started 6 hours ago: things after its first hour are new.
    expect(schoolNewSince([at(6), at(2)], now)).toEqual(at(5));
    expect(schoolNewSince([], now)).toBeNull();
  });
});

describe("kindFromText", () => {
  it.each([
    ["Maths WA2", "test"],
    ["Spelling test", "test"],
    ["Zoo trip consent form", "form"],
    ["Science worksheet due", "assignment"],
    ["Term 4 begins", "event"],
  ])("%s → %s", (title, kind) => {
    expect(kindFromText(title)).toBe(kind);
  });
});
