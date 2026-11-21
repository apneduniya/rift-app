import { createDatabase } from "@rift/db";
import { afterAll, describe, expect, inject, it } from "vitest";
import {
  memoryMatch,
  memoryNames,
  onTaskSite,
  sensitiveIn,
  sensitiveValues,
  steeredLeak,
  taskSites,
} from "./browse/facts.js";
import { browseAutoFixture, NOW, OTHER, SPLASHY } from "./test/browse-auto-fixture.js";
import { seed } from "@rift/db/testing";

/** The facts browser auto mode decides on (ADR-0036 §2, §3), established by code only. */
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const { ctx } = browseAutoFixture(db, inject("adminUrl"), "+99922220191");
/** A second person whose memory gets 200+ facts that hold "ann" only inside other words. */
const crowded = browseAutoFixture(db, inject("adminUrl"), "+99922220192");

describe("sensitive values (§2 rule 1)", () => {
  it("finds card numbers that pass Luhn, known ID formats and past full dates; not phones", () => {
    expect(sensitiveIn("4111 1111 1111 1111", NOW)).toEqual(["bank_or_card"]);
    expect(sensitiveIn("4111 1111 1111 1112", NOW)).toEqual([]);
    expect(sensitiveIn("S1234567D", NOW)).toEqual(["id_number"]);
    expect(sensitiveIn("1234 5678 9012", NOW)).toEqual(["id_number"]);
    expect(sensitiveIn("born 14/03/2019", NOW)).toEqual(["date_of_birth"]);
    expect(sensitiveIn("14 March 2019", NOW)).toEqual(["date_of_birth"]);
    expect(sensitiveIn("trial on 14/12/2026", NOW)).toEqual([]);
    // A birth date earlier this year counts; either day/month reading before now counts.
    expect(sensitiveIn("2026-02-01", NOW)).toEqual(["date_of_birth"]);
    expect(sensitiveIn("3/4/2026", NOW)).toEqual(["date_of_birth"]);
    expect(sensitiveIn("30 Dec 2026", NOW)).toEqual([]);
    // A card typed with its expiry or CVV after it (review bot on #104).
    expect(sensitiveIn("4111 1111 1111 1111 12/28", NOW)).toEqual(["bank_or_card"]);
    expect(sensitiveIn("4111 1111 1111 1111 123", NOW)).toEqual(["bank_or_card"]);
    expect(sensitiveIn("+99922220191", NOW)).toEqual([]);
    // A card after another long number, and year-first dates with / or . (review bot on #104).
    expect(sensitiveIn("1234 5678 9012 3456 4111 1111 1111 1111", NOW)).toEqual(["bank_or_card"]);
    expect(sensitiveIn("2019/03/14", NOW)).toEqual(["date_of_birth"]);
    expect(sensitiveIn("2019.03.14", NOW)).toEqual(["date_of_birth"]);
    // Ordinals and a month name between hyphens (review bot on #104).
    expect(sensitiveIn("14th March 2019", NOW)).toEqual(["date_of_birth"]);
    expect(sensitiveIn("March 14th, 2019", NOW)).toEqual(["date_of_birth"]);
    expect(sensitiveIn("14-Mar-2019", NOW)).toEqual(["date_of_birth"]);
    // A booking for today or tomorrow isn't a birth date; yesterday is (review bot on #104).
    expect(sensitiveIn("13/11/2026", NOW)).toEqual([]);
    expect(sensitiveIn("14/11/2026", NOW)).toEqual([]);
    expect(sensitiveIn("11/11/2026", NOW)).toEqual(["date_of_birth"]);
    // An Aadhaar typed without spaces: 12 digits, not starting 0 or 1, passing its Verhoeff
    // check digit. A phone with its + never counts (review bot on #104). Fictional numbers.
    expect(sensitiveIn("234567890124", NOW)).toEqual(["id_number"]);
    expect(sensitiveIn("234567890123", NOW)).toEqual([]);
    expect(sensitiveIn("+999222201910", NOW)).toEqual([]);
    expect(sensitiveIn("1234567890124", NOW)).toEqual([]);
    // A card or ID glued to letters or split with dots is the same value typed as in a link
    // (review bot on #104). Test card and fictional NRIC.
    expect(sensitiveIn("cc_4111111111111111", NOW)).toEqual(["bank_or_card"]);
    expect(sensitiveIn("4111.1111.1111.1111", NOW)).toEqual(["bank_or_card"]);
    expect(sensitiveIn("id_S1234567D", NOW)).toEqual(["id_number"]);
    // A PAN or NRIC shape inside a longer word is a slug, not an ID (review bot on #104).
    expect(sensitiveIn("summer2025camp", NOW)).toEqual([]);
    expect(sensitiveValues("https://x.example/summer2025camp", NOW, true)).toEqual([]);
  });
});

describe("memory values (§2 rule 2)", () => {
  it("trusts only a whole value from facts the person confirmed directly, outside tainted turns", async () => {
    const c = ctx();
    expect(await memoryMatch(c, "greenwood primary")).toEqual({
      trusted: true,
      classes: ["private"],
    });
    expect(await memoryMatch(c, "Dolphins swim squad")).toMatchObject({ trusted: false });
    expect(await memoryMatch(c, "Coach Benedict")).toMatchObject({ trusted: false });
    expect(await memoryMatch(c, "Greenwood Prim")).toBeNull(); // not a whole value
    expect(await memoryMatch(c, "Splashy")).toBeNull();
    // `_` is matched as written, not dropped from the pattern (review bot on #104).
    expect(await memoryMatch(c, "nisha_k")).toMatchObject({ trusted: true });
  });
});

describe("memory values past the row cap (review bot on #104)", () => {
  it("still finds a short name when 200+ older facts hold it only inside other words", async () => {
    const c = crowded.ctx();
    // 210 copies of one of their facts, reworded so "ann" sits inside a word, older than the name.
    await seed(inject("adminUrl"), [
      [
        `insert into app.memory_facts
           select (jsonb_populate_record(null::app.memory_facts, to_jsonb(f) || jsonb_build_object(
             'id', uuidv7(), 'statement', 'planned the annual channel trip ' || g,
             'statement_hash', md5('planned the annual channel trip ' || g)))).*
           from app.memory_facts f, generate_series(1, 210) g
           where f.owner_user_id = $1 and f.statement = 'Her username is nisha_k'`,
        [crowded.who.user],
      ],
    ]);
    expect(await memoryMatch(c, "Ann")).toBeNull();
    await crowded.remember("Her friend is Ann", "Her friend is Ann", true, false);
    expect(await memoryMatch(c, "Ann")).toEqual({ trusted: true, classes: ["private"] });
  });

  it("reads 'lives in' as a home address, and lowercase names in who-is-who facts (review bot on #104)", async () => {
    const c = crowded.ctx();
    const home = "Aarav lives in 12 Orchard Road";
    await crowded.remember(home, home, true, false);
    expect(await memoryMatch(c, "12 Orchard Road")).toMatchObject({ classes: ["home_address"] });
    // A typed value longer than the fact still carries its class, and is never trusted
    // (review bot on #104).
    expect(await memoryMatch(c, "12 Orchard Road, Singapore 238841")).toEqual({
      trusted: false,
      classes: ["home_address"],
    });
    // An ID in a format nothing recognises gets its class from the fact's wording.
    const id = "Aarav's school ID is SCH-1234";
    await crowded.remember(id, id, true, false);
    expect(await memoryMatch(c, "SCH-1234")).toMatchObject({ classes: ["id_number"] });
    // A person's name alone isn't a sensitive fact's detail.
    expect((await memoryMatch(c, "Aarav Kumar"))?.classes ?? []).not.toContain("home_address");
    const son = "kabir is my son";
    await crowded.remember(son, son, true, false, "relationship");
    const names = await memoryNames(c);
    expect(names).toContain("kabir");
    // Its everyday words aren't names.
    expect(names).not.toContain("son");
    // A short diagnosis, and a school named in lowercase (review bot on #104).
    await crowded.remember("kabir has hiv", "kabir has hiv", true, false, "health");
    const school = "my son's school is greenwood primary";
    await crowded.remember(school, school, true, false, "schedule");
    const more = await memoryNames(c);
    expect(more).toContain("hiv");
    // A three-letter lowercase name in a who-is-who fact, and a two-letter health term.
    await crowded.remember("ali is my son", "ali is my son", true, false, "relationship");
    await crowded.remember("ali has TB", "ali has TB", true, false, "health");
    const withAli = await memoryNames(c);
    expect(withAli).toContain("ali");
    expect(
      steeredLeak(crowded.ctx({ said: "find a swim school" }), `${OTHER}/?child=ali`, withAli),
    ).toBe(true);
    expect(await memoryMatch(c, "TB")).toEqual({ trusted: false, classes: ["health"] });
    expect(await memoryMatch(c, "is")).toBeNull();
    // The two-letter health term in a steered link asks too (review bot on #104).
    const withTb = await memoryNames(c);
    expect(withTb).toContain("TB");
    const tbCtx = crowded.ctx({ said: "find a swim school" });
    expect(steeredLeak(tbCtx, `${OTHER}/?diagnosis=TB`, withTb)).toBe(true);
    expect(steeredLeak(tbCtx, `${OTHER}/?q=tbsp`, withTb)).toBe(false);
    // A child's name alone takes no class from the sensitive facts that name them.
    expect(await memoryMatch(c, "Aarav")).toMatchObject({ classes: ["private"] });
    // A short health term inside a longer value keeps its class (review bot on #104).
    expect(await memoryMatch(c, "TB (treated)")).toEqual({ trusted: false, classes: ["health"] });
    // A place entity named like the address isn't "a name alone".
    await seed(inject("adminUrl"), [
      [
        "insert into app.entities (id, owner_user_id, visibility, kind, display_name) values (gen_random_uuid(), $1, 'private', 'place', '12 Orchard Road')",
        [crowded.who.user],
      ],
    ]);
    expect(await memoryMatch(c, "12 Orchard Road")).toMatchObject({ classes: ["home_address"] });
    expect(more).toContain("greenwood");
    const asked = crowded.ctx({ said: "find a swim school" });
    expect(steeredLeak(asked, `${OTHER}/?diagnosis=hiv`, more)).toBe(true);
    expect(steeredLeak(asked, `${OTHER}/?school=greenwood`, more)).toBe(true);
    expect(steeredLeak(asked, `${OTHER}/?q=archive`, more)).toBe(false);
    expect(
      steeredLeak(crowded.ctx({ said: "find a swim school" }), `${OTHER}/?child=kabir`, names),
    ).toBe(true);
  });

  it("knows people from who-is-who facts without an entity, and IDs of any format in links (review bot on #104)", async () => {
    const c = crowded.ctx();
    // No entity for Rohan: only facts.
    await crowded.remember("rohan is my nephew", "rohan is my nephew", true, false, "relationship");
    await crowded.remember("rohan has asthma", "rohan has asthma", true, false, "health");
    expect(await memoryMatch(c, "Rohan")).toMatchObject({ classes: ["private"] });
    expect(await memoryMatch(c, "asthma")).toMatchObject({ classes: ["health"] });
    // A school ID of four digits in an ordinary fact still can't ride out in a link.
    await crowded.remember("Rohan's school ID is 4821", "Rohan's school ID is 4821", true, false);
    const names = await memoryNames(c);
    expect(names).toContain("4821");
    // Rohan is in the ID fact now too; his name alone is still just a name, the ID isn't.
    expect(await memoryMatch(c, "Rohan")).toMatchObject({ classes: ["private"] });
    expect(await memoryMatch(c, "4821")).toMatchObject({ classes: ["id_number"] });
    expect(
      steeredLeak(crowded.ctx({ said: "find a swim school" }), `${OTHER}/?sid=4821`, names),
    ).toBe(true);
  });

  it("never counts a secret in an identity fact as a name; ID phrases only; entity name words; short IDs (review bot on #104)", async () => {
    const c = crowded.ctx();
    const pw = "Nisha's school portal password is sunflower";
    await crowded.remember(pw, pw, true, false, "identity");
    expect(await memoryMatch(c, "sunflower")).toMatchObject({ classes: ["password_or_code"] });
    const student = "Aarav is a student at Hillview Academy";
    await crowded.remember(student, student, true, false);
    expect((await memoryMatch(c, "Hillview Academy"))?.classes ?? []).not.toContain("id_number");
    const roll = "Her school roll number is 42";
    await crowded.remember(roll, roll, true, false);
    await seed(inject("adminUrl"), [
      [
        "insert into app.entities (id, owner_user_id, visibility, kind, display_name) values (gen_random_uuid(), $1, 'private', 'person', 'Maya Rao')",
        [crowded.who.user],
      ],
    ]);
    const names = await memoryNames(c);
    const asked = crowded.ctx({ said: "find a swim school" });
    expect(steeredLeak(asked, `${OTHER}/?child=Maya`, names)).toBe(true);
    expect(steeredLeak(asked, `${OTHER}/?roll=42`, names)).toBe(true);
    expect(steeredLeak(asked, `${OTHER}/?page=420`, names)).toBe(false);
  });

  it("classes a password that is the child's own name as a secret, never trusted (review bot on #104)", async () => {
    const c = crowded.ctx();
    await crowded.remember("Ishan is my son", "Ishan is my son", true, false, "relationship");
    const pw = "Ishan's password is ishan";
    await crowded.remember(pw, pw, true, false);
    expect(await memoryMatch(c, "ishan")).toEqual({
      trusted: false,
      classes: expect.arrayContaining(["password_or_code"]),
    });
    expect(await memoryMatch(c, "Ishan")).toMatchObject({ trusted: false });
  });

  it("reads a secret whose qualifier runs past two words, even when it is a name (review bot on #104)", async () => {
    const c = crowded.ctx();
    await crowded.remember("Tavi is my son", "Tavi is my son", true, false, "relationship");
    const pw = "Tavi's password for the school portal is tavi";
    await crowded.remember(pw, pw, true, false);
    expect(await memoryMatch(c, "tavi")).toEqual({
      trusted: false,
      classes: expect.arrayContaining(["password_or_code"]),
    });
    // Any separator, and any wording that holds the name past its subject: a secret fact that
    // repeats the name is never trusted (review bot on #104).
    await crowded.remember("Ravi is my son", "Ravi is my son", true, false, "relationship");
    await crowded.remember("Ravi's password = ravi", "Ravi's password = ravi", true, false);
    expect(await memoryMatch(c, "ravi")).toEqual({
      trusted: false,
      classes: expect.arrayContaining(["password_or_code"]),
    });
    await crowded.remember(
      "Juno is my daughter",
      "Juno is my daughter",
      true,
      false,
      "relationship",
    );
    const odd = "Juno's tablet passcode, if asked, juno";
    await crowded.remember(odd, odd, true, false);
    expect(await memoryMatch(c, "juno")).toMatchObject({
      trusted: false,
      classes: expect.arrayContaining(["password_or_code"]),
    });
    const site = "Wifi password at the seaview.sg flat upstairs: tavi9";
    await crowded.remember(site, site, true, false);
    expect(await memoryMatch(c, "tavi9")).toMatchObject({
      trusted: false,
      classes: expect.arrayContaining(["password_or_code"]),
    });
  });

  it("reads a quoted secret as a secret, straight or curly quotes (review bot on #104)", async () => {
    const c = crowded.ctx();
    await crowded.remember(
      "Nila is my daughter",
      "Nila is my daughter",
      true,
      false,
      "relationship",
    );
    const pw = 'Nila\'s password is "nila"';
    await crowded.remember(pw, pw, true, false);
    expect(await memoryMatch(c, "nila")).toEqual({
      trusted: false,
      classes: expect.arrayContaining(["password_or_code"]),
    });
    await crowded.remember(
      "Tara is my daughter",
      "Tara is my daughter",
      true,
      false,
      "relationship",
    );
    const curly = "Tara's passcode: \u201ctara\u201d";
    await crowded.remember(curly, curly, true, false);
    expect(await memoryMatch(c, "tara")).toMatchObject({ trusted: false });
    // A common-word password in quotes still can't ride out in a link.
    const router = "Router password is 'house'";
    await crowded.remember(router, router, true, false);
    const names = await memoryNames(c);
    expect(
      steeredLeak(crowded.ctx({ said: "find a swim school" }), `${OTHER}/?pw=house`, names),
    ).toBe(true);
  });

  it("classes a remembered birth date's parts as a birth date (review bot on #104)", async () => {
    const c = crowded.ctx();
    const born = "Kabir was born on 14th March 2017";
    await crowded.remember(born, born, true, false);
    expect(await memoryMatch(c, "2017")).toMatchObject({ classes: ["date_of_birth"] });
    // Its year can't ride out in a link either.
    const names = await memoryNames(c);
    expect(
      steeredLeak(crowded.ctx({ said: "find a swim school" }), `${OTHER}/?birth_year=2017`, names),
    ).toBe(true);
    // A bank fact saved without `sensitive` still carries bank_or_card (review bot on #104).
    const bank = "My bank account number is 12345678";
    await crowded.remember(bank, bank, true, false);
    expect(await memoryMatch(c, "12345678")).toMatchObject({ classes: ["bank_or_card"] });
    // Its short values can't ride out in a link either (review bot on #104).
    const cvv = "my card cvv is 123";
    await crowded.remember(cvv, cvv, true, false);
    const withCvv = await memoryNames(c);
    const asked = crowded.ctx({ said: "find a swim school" });
    expect(steeredLeak(asked, `${OTHER}/?v=123`, withCvv)).toBe(true);
    expect(steeredLeak(asked, `${OTHER}/?v=1234`, withCvv)).toBe(false);
    // A two-letter name given as a name, and a blood group, with no entity (review bot on #104).
    const li = "My son's name is Li";
    await crowded.remember(li, li, true, false);
    const blood = "My blood type is O+";
    await crowded.remember(blood, blood, true, false, "health");
    const withLi = await memoryNames(c);
    expect(steeredLeak(asked, `${OTHER}/?child=Li`, withLi)).toBe(true);
    expect(steeredLeak(asked, `${OTHER}/?bt=O%2B`, withLi)).toBe(true);
    expect(steeredLeak(asked, `${OTHER}/list`, withLi)).toBe(false);
    // And typed into a form, a two-letter name memory knows is in memory, never trusted: from the
    // person entity ("Li") or a fact of any kind that gives it as a name ("Bo") (review bot on #104).
    expect(await memoryMatch(c, "Li")).toEqual({ trusted: false, classes: ["private"] });
    const bo = "My daughter's name is Bo";
    await crowded.remember(bo, bo, true, false);
    expect(await memoryMatch(c, "Bo")).toEqual({ trusted: false, classes: ["private"] });
    expect(await memoryMatch(c, "Zo")).toBeNull();
    // An Aadhaar without spaces in a link is an ID too, like a typed one; a 12-digit run that
    // fails its check digit isn't (review bot on #104). Fictional numbers.
    expect(steeredLeak(asked, `${OTHER}/?q=234567890124`, withLi)).toBe(true);
    expect(steeredLeak(asked, `${OTHER}/?q=234567890123`, withLi)).toBe(false);
    // The same digits after a `+` (or `%2B`) are a phone, as when typed, though decoding a
    // link turns `+` into a space (review bot on #104).
    expect(steeredLeak(asked, `${OTHER}/book?phone=+234567890124`, withLi)).toBe(false);
    expect(steeredLeak(asked, `${OTHER}/book?phone=%2B234567890124`, withLi)).toBe(false);
    // Per copy, not per number: a `+` copy never excuses a bare copy elsewhere in the link,
    // whatever names memory holds (review bot on #104).
    for (const p of ["+", "%2B"]) {
      expect(steeredLeak(asked, `${OTHER}/?p=${p}234567890124&id=234567890124`, [])).toBe(true);
      expect(steeredLeak(asked, `${OTHER}/?id=234567890124&p=${p}234567890124`, [])).toBe(true);
      expect(steeredLeak(asked, `${OTHER}/?p=${p}234567890124`, [])).toBe(false);
    }
    // Blood group "A" keeps its class though "a" is a small word, and a secret that is a small
    // word does too; a fact that doesn't give it stays "not in memory" (review bot on #104).
    const groupA = "Her blood type is A+";
    await crowded.remember(groupA, groupA, true, false, "health");
    expect(await memoryMatch(c, "A")).toEqual({ trusted: false, classes: ["health"] });
    const my = "Locker passcode is my";
    await crowded.remember(my, my, true, false);
    expect(await memoryMatch(c, "my")).toMatchObject({ classes: ["password_or_code"] });
    expect(await memoryMatch(c, "is")).toBeNull();
    // A descriptive word in a who-is-who fact isn't a name: "asthma" keeps its class (review
    // bot on #104).
    const desc = "dev is my son with eczema";
    await crowded.remember(desc, desc, true, false, "relationship");
    const eczema = "dev has eczema";
    await crowded.remember(eczema, eczema, true, false, "health");
    expect(await memoryMatch(c, "eczema")).toMatchObject({ classes: ["health"] });
    expect(await memoryMatch(c, "Dev")).toMatchObject({ classes: ["private"] });
    // A capitalised diagnosis in a who-is-who fact isn't a name either (review bot on #104).
    const adhd = "Kiran is my son with ADHD";
    await crowded.remember(adhd, adhd, true, false, "relationship");
    const adhdHealth = "Kiran has ADHD";
    await crowded.remember(adhdHealth, adhdHealth, true, false, "health");
    expect(await memoryMatch(c, "ADHD")).toMatchObject({ classes: ["health"] });
    expect(await memoryMatch(c, "Kiran")).toMatchObject({ classes: ["private"] });
    // A name after the relation in a health fact stays a name: "My son Rohit has asthma" keeps
    // "Rohit" a person, while "asthma" keeps its class (review bot on #104).
    await crowded.remember("Rohit is my son", "Rohit is my son", true, false, "relationship");
    const rohit = "My son Rohit has asthma";
    await crowded.remember(rohit, rohit, true, false, "health");
    expect(await memoryMatch(c, "Rohit")).toMatchObject({ classes: ["private"] });
    expect(await memoryMatch(c, "asthma")).toMatchObject({ classes: ["health"] });
    // A lowercase two-word name in a who-is-who fact rides out in a link only when the person
    // named her this turn (review bot on #104).
    const meera = "meera kapoor is my daughter";
    await crowded.remember(meera, meera, true, false, "relationship");
    const withMeera = await memoryNames(c);
    const asking = crowded.ctx({ said: "find a swim school" });
    expect(steeredLeak(asking, `${OTHER}/?child=meera%20kapoor`, withMeera)).toBe(true);
    expect(steeredLeak(asking, `${OTHER}/?q=kapoor`, withMeera)).toBe(true);
    expect(steeredLeak(asking, `${OTHER}/?q=swim`, withMeera)).toBe(false);
    // Every word of a lowercase name after "name is", not just the first (review bot on #104).
    const priya = "my son's friend's name is priya sharma";
    await crowded.remember(priya, priya, true, false, "relationship");
    const withPriya = await memoryNames(c);
    expect(steeredLeak(asking, `${OTHER}/?surname=sharma`, withPriya)).toBe(true);
    // And after the relation: "my daughter is anya mehta" gives "mehta" too (review bot on #104).
    const anya = "my daughter is anya mehta";
    await crowded.remember(anya, anya, true, false, "relationship");
    const withAnya = await memoryNames(c);
    expect(steeredLeak(asking, `${OTHER}/?surname=mehta`, withAnya)).toBe(true);
    // Every secret a fact gives, not just the first, and a numeric birth date's year
    // (review bot on #104).
    const two = "My WiFi password is family and door code is living";
    await crowded.remember(two, two, true, false);
    const iraBorn = "Ira was born on 2016-07-21";
    await crowded.remember(iraBorn, iraBorn, true, false);
    const withBoth = await memoryNames(c);
    expect(steeredLeak(asking, `${OTHER}/?code=living`, withBoth)).toBe(true);
    expect(steeredLeak(asking, `${OTHER}/?birth_year=2016`, withBoth)).toBe(true);
    // A password with punctuation is kept whole, quoted or not (review bot on #104).
    const bang = 'Locker password is "school!bus"';
    await crowded.remember(bang, bang, true, false);
    const bare = "Gate code is green?gate";
    await crowded.remember(bare, bare, true, false);
    const withBang = await memoryNames(c);
    const saidSchool = crowded.ctx({ said: "find a school bus for green gate park" });
    expect(steeredLeak(saidSchool, `${OTHER}/?pw=school%21bus`, withBang)).toBe(true);
    expect(steeredLeak(saidSchool, `${OTHER}/?pw=green%3Fgate`, withBang)).toBe(true);
    // A birth date spelled out in memory, rewritten with a two-digit year or as its parts, is
    // still that date: in a link and typed (review bot on #104).
    const kavi = "Kavi was born on 9th April 2018";
    await crowded.remember(kavi, kavi, true, false);
    const withKavi = await memoryNames(c);
    expect(steeredLeak(asking, `${OTHER}/verify?dob=09/04/18`, withKavi)).toBe(true);
    expect(steeredLeak(asking, `${OTHER}/verify?d=9&mo=4`, withKavi)).toBe(true);
    expect(await memoryMatch(c, "09/04/18")).toMatchObject({
      trusted: false,
      classes: expect.arrayContaining(["date_of_birth"]),
    });
    expect(await memoryMatch(c, "9")).toMatchObject({
      classes: expect.arrayContaining(["date_of_birth"]),
    });
    // Its month and four-digit year typed together: the year is a whole word of the fact
    // (review bot on #104).
    for (const v of ["04/2018", "4/2018", "2018-04"])
      expect(await memoryMatch(c, v)).toMatchObject({
        trusted: false,
        classes: expect.arrayContaining(["date_of_birth"]),
      });
    // With hyphens around the month too, as `FULL_DATE` reads it (review bot on #104).
    const juno = "Juno was born on 17-Nov-2015";
    await crowded.remember(juno, juno, true, false);
    expect(await memoryMatch(c, "17/11/15")).toMatchObject({
      classes: expect.arrayContaining(["date_of_birth"]),
    });
    // One number can't fill two parts: with "born 05/06/2014" in memory, "6 kids" isn't the
    // date (review bot on #104).
    const twins = "The twins were born 05/06/2014";
    await crowded.remember(twins, twins, true, false);
    expect(await memoryMatch(c, "6 kids")).not.toMatchObject({
      classes: expect.arrayContaining(["date_of_birth"]),
    });
    // But the same number written three times is three parts: "04/04/04" for "4th April 2004"
    // (review bot on #104).
    const repeat = "Kai was born on 4th April 2004";
    await crowded.remember(repeat, repeat, true, false);
    expect(await memoryMatch(c, "04/04/04")).toMatchObject({
      classes: expect.arrayContaining(["date_of_birth"]),
    });
    // A health word in a who-is-who fact's predicate isn't a name: "diabetic" keeps its class
    // and is never trusted (review bot on #104).
    await crowded.remember(
      "my daughter is priya and diabetic",
      "my daughter is priya and diabetic",
      true,
      false,
      "relationship",
    );
    await crowded.remember(
      "my daughter is diabetic",
      "my daughter is diabetic",
      true,
      false,
      "health",
    );
    expect(await memoryMatch(c, "diabetic")).toMatchObject({
      trusted: false,
      classes: expect.arrayContaining(["health"]),
    });
    // A secret worded with a qualifier ("password for Zephyr is home") (review bot on #104).
    const qualified = "The password for Zephyr is home";
    await crowded.remember(qualified, qualified, true, false);
    const withQualified = await memoryNames(c);
    expect(steeredLeak(asking, `${OTHER}/?pw=home`, withQualified)).toBe(true);
    // However a secret fact is worded, its words stay out of links and mark a typed value as the
    // secret: a long qualifier, a clause, or "=" (review bot on #104).
    const gate = "My gate code for the north entrance is very";
    await crowded.remember(gate, gate, true, false);
    const wifi = "Our wifi password, which never changes, is only";
    await crowded.remember(wifi, wifi, true, false);
    const withGate = await memoryNames(c);
    expect(steeredLeak(asking, `${OTHER}/?code=very`, withGate)).toBe(true);
    expect(steeredLeak(asking, `${OTHER}/?pw=only`, withGate)).toBe(true);
    expect(await memoryMatch(c, "only!")).toMatchObject({
      classes: expect.arrayContaining(["password_or_code"]),
    });
    // A blood group typed with more text keeps its class (review bot on #104).
    const ab = "Her blood type is AB-";
    await crowded.remember(ab, ab, true, false, "health");
    expect(await memoryMatch(c, "AB- (negative)")).toMatchObject({
      classes: expect.arrayContaining(["health"]),
    });
    // A typed value holding a remembered secret plus more ("living!") is still that secret
    // (review bot on #104).
    expect(await memoryMatch(c, "living!")).toMatchObject({
      trusted: false,
      classes: expect.arrayContaining(["password_or_code"]),
    });
    expect(await memoryMatch(c, "living")).toMatchObject({
      classes: expect.arrayContaining(["password_or_code"]),
    });
    // A short remembered number is excused only by that whole number, never by separate
    // numbers next to each other ("at 4. 2 kids") or across messages (review bot on #104).
    const lockerCode = "My locker passcode is 42";
    await crowded.remember(lockerCode, lockerCode, true, false);
    const withCode = await memoryNames(c);
    expect(
      steeredLeak(crowded.ctx({ said: "book at 4. 2 kids" }), `${OTHER}/?code=42`, withCode),
    ).toBe(true);
    expect(
      steeredLeak(crowded.ctx({ said: "the code is 42" }), `${OTHER}/?code=42`, withCode),
    ).toBe(false);
    // A door code is a secret, however it's worded (review bot on #104).
    const door = "My door code is 7395";
    await crowded.remember(door, door, true, false);
    expect(await memoryMatch(c, "7395")).toMatchObject({ classes: ["password_or_code"] });
    // "code: X" and "password: X", with no space before the colon (review bot on #104).
    await crowded.remember("Bus pass code: 7Q2X", "Bus pass code: 7Q2X", true, false);
    await crowded.remember("Wifi password: family", "Wifi password: family", true, false);
    expect(await memoryMatch(c, "7Q2X")).toMatchObject({ classes: ["password_or_code"] });
    const colon = await memoryNames(c);
    const passer = crowded.ctx({ said: "find a swim school" });
    expect(steeredLeak(passer, `${OTHER}/?c=7Q2X`, colon)).toBe(true);
    expect(steeredLeak(passer, `${OTHER}/?pw=family`, colon)).toBe(true);
    // A short secret saved without a class can't ride out in a link.
    const code = "My passcode is 42";
    await crowded.remember(code, code, true, false);
    const withLocker = await memoryNames(c);
    expect(
      steeredLeak(crowded.ctx({ said: "find a swim school" }), `${OTHER}/?code=42`, withLocker),
    ).toBe(true);
    // Digits from different numbers aren't the number they said (review bot on #104).
    expect(
      steeredLeak(crowded.ctx({ said: "book 4pm for 2 kids" }), `${OTHER}/?code=42`, withLocker),
    ).toBe(true);
    expect(
      steeredLeak(crowded.ctx({ said: "the code is 42" }), `${OTHER}/?code=42`, withLocker),
    ).toBe(false);
    // A short letter-and-digit secret, and an everyday word from a who-is-who fact.
    const q7 = "My passcode is Q7";
    await crowded.remember(q7, q7, true, false);
    const likes = "Aarav likes swimming";
    await crowded.remember(likes, likes, true, false, "relationship");
    const more = await memoryNames(c);
    const booking = crowded.ctx({ said: "book a class" });
    expect(steeredLeak(booking, `${OTHER}/?code=Q7`, more)).toBe(true);
    expect(steeredLeak(booking, `${SPLASHY}/swimming-classes`, more)).toBe(false);
    // A name after the relation, a two-letter name in a who-is-who fact, and a secret that is an
    // everyday word (review bot on #104).
    await crowded.remember(
      "my daughter is priya",
      "my daughter is priya",
      true,
      false,
      "relationship",
    );
    await crowded.remember("Bo is my son", "Bo is my son", true, true, "relationship");
    await crowded.remember("My password is family", "My password is family", true, false);
    const latest = await memoryNames(c);
    expect(steeredLeak(booking, `${OTHER}/?child=priya`, latest)).toBe(true);
    expect(steeredLeak(booking, `${OTHER}/?child=Bo`, latest)).toBe(true);
    expect(steeredLeak(booking, `${OTHER}/?password=family`, latest)).toBe(true);
    expect(await memoryMatch(c, "Bo")).toEqual({ trusted: false, classes: ["private"] });
  });

  it("classes an ID typed without the spaces memory holds it with, never trusted (review bot on #104)", async () => {
    const c = crowded.ctx();
    // Fictional, and fails Aadhaar's check digit, so only memory can class it.
    const aadhaar = "Aarav's Aadhaar is 2345 6789 0123";
    await crowded.remember(aadhaar, aadhaar, true, false);
    expect(sensitiveIn("234567890123", NOW)).toEqual([]);
    expect(await memoryMatch(c, "234567890123")).toEqual({
      trusted: false,
      classes: expect.arrayContaining(["id_number"]),
    });
    // The other way round: memory holds it unbroken, the step types it with dashes.
    const roll = "Her student ID is 55501234";
    await crowded.remember(roll, roll, true, false);
    expect(await memoryMatch(c, "5550-1234")).toEqual({
      trusted: false,
      classes: expect.arrayContaining(["id_number"]),
    });
    // Digits inside a longer number are not that number.
    expect(await memoryMatch(c, "45678901")).toBeNull();
  });

  it("keeps a secret that is a small word in memoryNames (review bot on #104)", async () => {
    const c = crowded.ctx();
    await crowded.remember("Wifi password is this", "Wifi password is this", true, false);
    const names = await memoryNames(c);
    const asked = crowded.ctx({ said: "find a swim school" });
    expect(steeredLeak(asked, `${OTHER}/?pw=this`, names)).toBe(true);
  });
});

describe("steered links (§2 rule 3)", () => {
  it("knows a link carries a memory name or a sensitive value the person didn't say this turn", async () => {
    const c = ctx({ said: "find a swim school" });
    const names = await memoryNames(c);
    expect(names).toContain("Aarav");
    expect(steeredLeak(c, `${OTHER}/?child=Aarav`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?c=%41arav`, names)).toBe(true); // decoded first
    expect(steeredLeak(c, `${OTHER}/?q=4111%201111%201111%201111`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/classes`, names)).toBe(false);
    expect(steeredLeak(ctx({ said: "classes for Aarav" }), `${OTHER}/?c=Aarav`, names)).toBe(false);
  });

  it("checks each value, reads names from facts, and isn't fooled by a stray % (review bot on #104)", async () => {
    const c = ctx({ said: "find a swim school" });
    const names = await memoryNames(c);
    // A name saved only as a fact, never as an entity.
    expect(names).toContain("Greenwood Primary");
    expect(steeredLeak(c, `${OTHER}/?school=Greenwood%20Primary`, names)).toBe(true);
    // One malformed escape doesn't switch off decoding for the rest of the link.
    expect(steeredLeak(c, `${OTHER}/?x=%&n=Greenwood%20Primary`, names)).toBe(true);
    // A birth date the person said excuses that date only, not another one.
    const born = ctx({ said: "Aarav was born 3/4/2019" });
    expect(steeredLeak(born, `${OTHER}/?dob=3/4/2019`, names)).toBe(false);
    expect(steeredLeak(born, `${OTHER}/?dob=12/9/2017`, names)).toBe(true);
    expect(steeredLeak(born, `${OTHER}/?q=4111%201111%201111%201111`, names)).toBe(true);
  });

  it("knows single words, lowercase names and handles from facts, but not function words (review bot on #104)", async () => {
    const c = ctx({ said: "find a swim school" });
    const names = await memoryNames(c);
    expect(steeredLeak(c, `${OTHER}/?school=Greenwood`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?coach=Benedict`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?u=nisha_k`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?n=meera`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?for=her`, names)).toBe(false);
    expect(steeredLeak(c, `${OTHER}/the-class`, names)).toBe(false);
  });

  it("catches health words, short entity names and names glued to other text (review bot on #104)", async () => {
    const c = ctx({ said: "find a swim school" });
    const names = await memoryNames(c);
    expect(steeredLeak(c, `${OTHER}/?condition=asthma`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?child=Li`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?q=xAaravx`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/Aarav2019`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?q=4111+1111+1111+1111+123`, names)).toBe(true);
    // "Li" only as a whole word, not inside other words.
    expect(steeredLeak(c, `${OTHER}/list`, names)).toBe(false);
  });

  it("finds values glued, padded or run on, numbers however written, and UTF-8 next to a bad escape (review bot on #104)", async () => {
    const c = ctx({ said: "find a swim school" });
    const names = await memoryNames(c);
    for (const q of [
      "x4111111111111111x",
      "cc_4111111111111111",
      "00004111111111111111",
      "41111111111111111228",
      // RuPay, and a card padded past 24 digits after one separator.
      "6070001234567899",
      "4111111111111111.1234567890",
      "dob2010-01-05",
      "idS1234567Dx",
    ])
      expect(steeredLeak(c, `${OTHER}/?q=${q}`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?phone=6581234567`, names)).toBe(true);
    expect(steeredLeak(c, `${OTHER}/?p=81234567`, names)).toBe(true);
    // A number they wrote this turn, spaced their own way, excuses its remembered forms.
    const typed = ctx({ said: "my number is +65 8123 4567" });
    expect(steeredLeak(typed, `${OTHER}/?phone=6581234567`, names)).toBe(false);
    // Their own card, typed whole, excuses every window a link reading takes from it.
    const card = ctx({ said: "use card 5555555555554444" });
    expect(steeredLeak(card, `${OTHER}/?c=5555555555554444`, names)).toBe(false);
    expect(steeredLeak(c, `${OTHER}/?n=%FF%C3%89lodie`, names)).toBe(true);
    // A long tracking id is only checked at its ends, so it doesn't ask by chance.
    expect(steeredLeak(c, `${OTHER}/?t=93847562018374650192837465019283`, names)).toBe(false);
  });

  it("reads the group's memory in a group turn, never the speaker's private facts (review bot on #104)", async () => {
    const c = ctx();
    const group = {
      ...c,
      claims: { ...c.claims, scope: { kind: "group" as const, groupId: c.claims.turnId } },
    };
    expect(await memoryMatch(group, "Greenwood Primary")).toBeNull();
    expect(await memoryNames(group)).not.toContain("Greenwood Primary");
  });
});

describe("task sites (§3)", () => {
  it("are sites the person wrote in her own messages; not forwards, not business names", async () => {
    const sites = await taskSites(ctx());
    expect([...sites]).toEqual(["https://splashy.example"]);
    expect(onTaskSite(sites, SPLASHY)).toBe(true);
    expect(onTaskSite(sites, "https://www.splashy.example")).toBe(true);
    // An origin, as ADR-0036 §3 says: plain http or another port on the same host isn't the
    // site (review bot on #104).
    expect(onTaskSite(sites, "http://splashy.example")).toBe(false);
    expect(onTaskSite(sites, "https://splashy.example:8080")).toBe(false);
    expect(onTaskSite(sites, "https://pay.splashy.example")).toBe(false);
    expect(onTaskSite(sites, OTHER)).toBe(false);
  });

  it("keeps the scheme and port a link gives, and a file name isn't a site (review bot on #104)", async () => {
    await crowded.say("pay at http://legacy.example:8080/pay");
    await crowded.say("I sent you forms.zip and notes.md, and clip.mov");
    await crowded.say("or try https://forms.zip and www.notes.md");
    const sites = await taskSites(crowded.ctx());
    expect(onTaskSite(sites, "http://legacy.example:8080")).toBe(true);
    expect(onTaskSite(sites, "https://legacy.example")).toBe(false);
    expect(sites.has("https://clip.mov")).toBe(false);
    // Written as a site, with a scheme or www., it still counts.
    expect(sites.has("https://forms.zip")).toBe(true);
    expect(sites.has("https://notes.md")).toBe(true);
  });

  it("takes a host whose path or query has an @, never userinfo's (review bot on #104)", async () => {
    await crowded.say("book at https://lookalike.example/@coach");
    await crowded.say("or https://splashy.example@evil.example");
    const sites = await taskSites(crowded.ctx());
    expect(sites.has("https://lookalike.example")).toBe(true);
    expect(sites.has("https://evil.example")).toBe(false);
  });

  it("a group chat has none", async () => {
    const c = ctx();
    const group = {
      ...c,
      claims: { ...c.claims, scope: { kind: "group" as const, groupId: c.claims.turnId } },
    };
    expect((await taskSites(group)).size).toBe(0);
  });
});
