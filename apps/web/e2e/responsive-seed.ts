import { createHash, randomBytes } from "node:crypto";
import { childKeys, signConnectLink, uuidv7 } from "@rift/core";
import {
  createDatabase,
  gwOwnWaChatsSync,
  gwOwnWaIngest,
  gwOwnWaLinked,
  gwOwnWaSessions,
  ownWaChatsMine,
  ownWaRequestLink,
  ownWaSetPicked,
  recordInbound,
  tripItems,
  withSystem,
  withUser,
} from "@rift/db";
import { type AppsClient, callTool, type ToolContext, v1Tools } from "@rift/tools";
import pg from "pg";
import { adminUrl, appUrl, days, jid, SLS_ITEM, sgt } from "./visual-seed";

/**
 * The edge cases responsive.spec.ts adds to the shared seed, all fictional (example.com, +999):
 *
 * - **The long family**: names, emails, titles and labels at the limits the database and the
 *   forms allow (family and profile names 40, trip titles 80, trip items 120, school items 200,
 *   vault labels 80, WhatsApp group names 100), a 35-letter word with no break in each, all eight
 *   member colours, open invites, a full week, approval cards and a busy School page.
 * - **The empty family**: a parent who finished sign-up and has nothing yet.
 * - **A child's session** (Aarav, in the Tan family the shared seed made).
 * - **Expired and missing**: an expired and a revoked invite, an expired and a finished login
 *   check, and a signed plan reconnect link (CONNECT_LINK_KEY, set by visual.sh).
 */

/** One word, no break: 35 letters. */
export const WORD = "Wolfeschlegelsteinhausenbergerdorff";
const word = WORD.toLowerCase();
const LONG_EMAIL = `anastasia.maximiliana.${word}@example.com`;

/** Sessions and ids for edge routes, by name (`:name` in a path). */
export const EDGE: Record<string, string> = {};

const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const session = () => randomBytes(32).toString("base64url");
const fill = (text: string, n: number) => (text.length >= n ? text.slice(0, n) : text);

const apps = (email: string): AppsClient => ({
  async accounts(_u, toolkits) {
    return (["gmail", "googlecalendar"] as const)
      .filter((t) => toolkits.includes(t))
      .map((toolkit) => ({ label: email, provider: "google", toolkit, sharing: "busy_free" }));
  },
  async execute() {
    return { ok: true, data: { id: `seed-${uuidv7()}` } };
  },
});

/** One calendar event as the refresher stores it, 45 minutes long. */
const event = (id: string, title: string, day: number, h: number, location: string | null) => ({
  id,
  title,
  location,
  starts_at: sgt(day, h, 0),
  ends_at: new Date(Date.parse(sgt(day, h, 0)) + 45 * 60_000).toISOString(),
  all_day: false,
});

/** A date in Singapore, `n` days from today. */
const day = (n: number) => sgt(n, 12).slice(0, 10);

export async function seedEdges(mayaSession: string): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const q = async (text: string, values: unknown[] = []) => (await admin.query(text, values)).rows;
  const user = async (name: string, status = "active") => {
    const id = uuidv7();
    await q(
      "insert into app.users (id, display_name, time_zone, status, onboarding_step) values ($1, $2, 'Asia/Singapore', $3, null)",
      [id, name, status],
    );
    return id;
  };
  const signIn = async (userId: string) => {
    const s = session();
    await q(
      "insert into app.web_sessions (id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')",
      [uuidv7(), userId, hash(s)],
    );
    return s;
  };
  const phone = async (userId: string) => {
    const number = `+9993${Math.floor(Math.random() * 1e7)}`;
    await q(
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), userId, number],
    );
    return number;
  };
  const member =
    "insert into app.household_members (id, household_id, user_id, role, display_name, colour, style, age, school_level) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)";

  let anastasia = "";
  let sender = "";
  let longHousehold = "";
  let longChild = { id: "", name: "" };
  try {
    // ---- The long family ----
    longHousehold = uuidv7();
    await q("insert into app.households (id, name) values ($1, $2)", [longHousehold, WORD]);
    anastasia = await user(`Anastasia-Maximiliana ${WORD}`);
    const bartholomew = await user(`Bartholomew Fitzwilliam ${WORD}`);
    const childName = "Maximiliantheodorbartholomewchristopher";
    const child = await user(`${childName} ${WORD}`);
    const teen = await user("Persephone Araminta Fairweather-Montgomery");
    await q(member, [
      uuidv7(),
      longHousehold,
      anastasia,
      "admin",
      null,
      "rose",
      "warm",
      null,
      null,
    ]);
    await q(member, [
      uuidv7(),
      longHousehold,
      bartholomew,
      "co_admin",
      null,
      "teal",
      "direct",
      null,
      null,
    ]);
    const childMember = uuidv7();
    await q(member, [
      childMember,
      longHousehold,
      child,
      "child",
      null,
      "gold",
      "playful",
      15,
      "Secondary 3 Express",
    ]);
    longChild = { id: childMember, name: `${childName} ${WORD}` };
    EDGE["longmember"] = childMember;
    await q(member, [uuidv7(), longHousehold, teen, "child", null, "sky", "playful", 13, "Sec 1"]);
    // ADR-0035: a second co-admin and a grown-up adult (every colour is taken: none).
    const secondCo = uuidv7();
    await q(member, [
      secondCo,
      longHousehold,
      await user(`Clementine-Rosalind Fitzwilliam-Smythe ${WORD}`),
      "co_admin",
      null,
      null,
      "direct",
      null,
      null,
    ]);
    EDGE["longco"] = secondCo;
    const adult = uuidv7();
    await q(member, [
      adult,
      longHousehold,
      await user(`Grandfather Augustus-Leopold ${WORD}`),
      "adult",
      null,
      null,
      "warm",
      null,
      null,
    ]);
    EDGE["longadult"] = adult;
    for (const [name, colour, age, level] of [
      ["Seraphinaevangelinaclementinebeatrix", "plum", 9, "Primary 3"],
      ["Ottoline Persephone Araminta Fairweather", "coral", 7, "Primary 1"],
      ["Ethan", "sage", 5, "K2"],
      ["Mei", "cinnamon", 3, null],
    ] as const)
      await q(member, [
        uuidv7(),
        longHousehold,
        null,
        "child_profile",
        name,
        colour,
        null,
        age,
        level,
      ]);
    for (const name of [
      "Bartholomew's sister Clementine-Rosalind",
      "Grandmother Wilhelmina Fairweather-Smyth",
      WORD,
    ])
      await q(
        "insert into app.household_invites (id, household_id, token_hash, role, invitee_name, invited_by, expires_at) values ($1, $2, $3, $4, $5, $6, now() + interval '7 days')",
        [
          uuidv7(),
          longHousehold,
          hash(session()),
          name.startsWith("Grandmother") ? "adult" : "child",
          fill(name, 40),
          anastasia,
        ],
      );
    // An expired and a revoked invite, for /join.
    for (const [key, extra] of [
      [
        "expiredInvite",
        "created_at = now() - interval '10 days', expires_at = now() - interval '3 days'",
      ],
      ["revokedInvite", "revoked_at = now() - interval '1 day'"],
    ] as const) {
      const token = session();
      const id = uuidv7();
      await q(
        "insert into app.household_invites (id, household_id, token_hash, role, invitee_name, invited_by, expires_at) values ($1, $2, $3, 'co_admin', $4, $5, now() + interval '7 days')",
        [id, longHousehold, hash(token), "Clementine-Rosalind Fitzwilliam-Smythe", anastasia],
      );
      await q(`update app.household_invites set ${extra} where id = $1`, [id]);
      EDGE[key] = token;
    }
    EDGE["long"] = await signIn(anastasia);
    sender = await phone(anastasia);
    for (const toolkit of ["gmail", "googlecalendar"])
      await q(
        "insert into app.connected_accounts (id, user_id, provider, provider_account_id, external_account_id, toolkit, email, sharing, scopes) values ($1, $2, 'composio', $3, $3, $4, $5, 'family_items', '{}')",
        [uuidv7(), anastasia, `fake_${toolkit}_${uuidv7()}`, toolkit, LONG_EMAIL],
      );
    await q(
      "insert into app.connected_accounts (id, user_id, provider, provider_account_id, external_account_id, toolkit, email, sharing, scopes) values ($1, $2, 'composio', $3, $3, 'googlecalendar', $4, 'family_items', '{}')",
      [
        uuidv7(),
        bartholomew,
        `fake_googlecalendar_${uuidv7()}`,
        `bartholomew.fitzwilliam.${word}@example.com`,
      ],
    );
    for (const text of [
      `Sign the ${WORD} consent form for the overnight camp and return it to the form teacher`,
      "Book the dentist",
      WORD + WORD,
    ])
      await q(
        "insert into app.reminders (id, user_id, text, due_at, time_zone) values ($1, $2, $3, now() + interval '30 minutes', 'Asia/Singapore')",
        [uuidv7(), anastasia, text],
      );

    // A full week: five items a day for both parents, long titles and places.
    const store = async (who: string, account: string, events: object[]) => {
      await q("select set_config('app.user_id', $1, false)", [who]);
      await q(
        "select app_private.week_store_account('googlecalendar', $1, now() - interval '1 day', now() + interval '8 days', true, $2::jsonb)",
        [account, JSON.stringify(events)],
      );
      await q("select set_config('app.user_id', '', false)");
    };
    const titles = [
      `${WORD} swimming championship qualifiers, heats and finals`,
      "Pickup",
      WORD,
      "Parent-teacher meeting with the form teacher and the year head about subject combinations",
      "Piano",
    ];
    const mine: object[] = [];
    const his: object[] = [];
    for (let d = 0; d < 7; d++)
      titles.forEach((t, i) => {
        (i % 2 ? his : mine).push(
          event(
            `l-${d}-${i}`,
            t,
            d,
            8 + i * 2,
            i === 0 ? `${WORD} Sports Hall, 1 Bishan Street 14, Singapore` : null,
          ),
        );
      });
    await store(anastasia, LONG_EMAIL, mine);
    await store(bartholomew, `bartholomew.fitzwilliam.${word}@example.com`, his);
    await q("select app_private.week_refreshed($1)", [longHousehold]);
    const [weekItem] = await q(
      "select id from app.week_items where household_id = $1 and external_id = 'l-1-0'",
      [longHousehold],
    );
    EDGE["longweekitem"] = weekItem?.id ?? "";

    // School: items at the 200-character limit, filed as the toolhost files them.
    const source = uuidv7();
    await q(
      `insert into app.school_mail_seen (id, household_id, user_id, toolkit, account, message_id, label, status)
       values ($1::uuid, $2, $3, 'gmail', $4, $1::text, 'School mail', 'done')`,
      [source, longHousehold, anastasia, LONG_EMAIL],
    );
    await q("select set_config('app.user_id', $1, false)", [anastasia]);
    await q(
      "select app_private.school_file_items($1, 'mail'::app.school_source_kind, $2, 'School mail', null, $3::jsonb)",
      [
        childMember,
        source,
        JSON.stringify([
          {
            external_id: "l1",
            kind: "assignment",
            title: fill(
              `${WORD} geography fieldwork report on coastal erosion along the East Coast Park, with photographs, a hand-drawn map, interviews with three residents and a bibliography in the school's format`,
              200,
            ),
            subject: `Geography, ${WORD}`,
            due_at: days(2),
            all_day: true,
            status: "due",
          },
          {
            external_id: "l2",
            kind: "test",
            title: WORD,
            subject: WORD,
            due_at: days(4),
            all_day: true,
          },
          { external_id: "l3", kind: "grade", title: `${WORD} oral presentation`, grade: "A1" },
          {
            external_id: "l4",
            kind: "form",
            title: `Overnight camp consent, ${WORD} Outdoor Adventure Centre`,
            sign_in: "Parents Gateway",
            due_at: days(3),
            all_day: true,
          },
          {
            external_id: "l5",
            kind: "announcement",
            title: `The ${WORD} Hall is closed for repairs until further notice; assemblies move to the field`,
          },
        ]),
      ],
    );
    await q("select set_config('app.user_id', '', false)");
    await q(
      "insert into app.live_pages (household_id, kind, refreshed_at) values ($1, 'school', now()) on conflict (household_id, kind) do update set refreshed_at = excluded.refreshed_at",
      [longHousehold],
    );

    // Tasks (ADR-0034): titles at 120, one overdue with an amount, one private.
    await q(
      `insert into app.family_tasks (id, household_id, user_id, assignee_user_id, private, title, area, due_on, amount, currency, source)
       values ($1, $2, $3, $3, false, $4, 'bills', current_date - 2, 1234567.89, 'SGD', 'chat'),
              ($5, $2, $3, $3, true, $6, 'work', current_date + 9, null, null, 'chat')`,
      [
        uuidv7(),
        longHousehold,
        anastasia,
        fill(`Pay the ${WORD} condominium management fund and sinking fund contributions`, 120),
        uuidv7(),
        fill(`Send the ${WORD} quarterly review deck to the regional leadership team`, 120),
      ],
    );

    // Vault: labels at 80, a long username hint.
    const vaultItem = uuidv7();
    await q(
      "insert into app.vault_items (id, household_id, member_id, platform, origin, label, username_hint, secret_envelope, added_by, use_by, last_used_at, last_read_ok_at) values ($1, $2, $3, 'other', $4, $5, $6, '{\"v\":1}', $7, 'parents', $8, $8)",
      [
        vaultItem,
        longHousehold,
        childMember,
        `https://${word}.school.example`,
        fill(`${WORD} Secondary School student portal and timetable`, 80),
        `maximiliantheodor.${word}@school.example`,
        anastasia,
        days(-1),
      ],
    );
    EDGE["longvaultitem"] = vaultItem;
    await q(
      "insert into app.vault_activity (id, household_id, item_id, item_label, member_id, actor_user_id, private_to, action, result, at) values ($1, $2, $3, $4, $5, $6, null, 'used', 'ok', now() - interval '1 hour')",
      [uuidv7(), longHousehold, vaultItem, WORD, childMember, anastasia],
    );

    // ---- The empty family: signed up, nothing yet ----
    const empty = await user("Lin Ng");
    const emptyHousehold = uuidv7();
    await q("insert into app.households (id, name) values ($1, 'Ng family')", [emptyHousehold]);
    await q(member, [uuidv7(), emptyHousehold, empty, "admin", null, "sky", "warm", null, null]);
    await phone(empty);
    EDGE["empty"] = await signIn(empty);

    // ---- Aarav (a child) signed in, and Maya's expired and finished login checks ----
    const [aarav] = await q("select id from app.users where display_name = 'Aarav Tan'");
    EDGE["child"] = await signIn(aarav.id);
    const [maya] = await q("select s.user_id from app.web_sessions s where s.token_hash = $1", [
      hash(mayaSession),
    ]);
    const [item] = await q("select household_id from app.vault_items where id = $1", [SLS_ITEM]);
    for (const [key, state] of [
      ["expiredCheck", "expired"],
      ["doneCheck", "done"],
    ] as const) {
      const task = uuidv7();
      const check = uuidv7();
      await q(
        "insert into app.browser_tasks (id, household_id, item_id, requested_by, state) values ($1, $2, $3, $4, 'failed')",
        [task, item.household_id, SLS_ITEM, maya.user_id],
      );
      await q(
        "insert into app.vault_checks (id, task_id, item_id, user_id, kind, state, expires_at) values ($1, $2, $3, $4, 'singpass', $5, now() - interval '1 hour')",
        [check, task, SLS_ITEM, maya.user_id, state],
      );
      EDGE[key] = check;
    }
    // A signed plan reconnect link for Maya (/reconnect/[token]).
    const key = process.env["CONNECT_LINK_KEY"];
    if (key) {
      await q(
        "insert into app.ai_plans (id, owner_user_id, household_id, provider, plan_type, status) values ($1, $2, $3, 'claude', 'max', 'signed_out')",
        [uuidv7(), maya.user_id, item.household_id],
      );
      EDGE["reconnect"] = signConnectLink(
        {
          userId: maya.user_id,
          app: "plan",
          conversationId: uuidv7(),
          exp: Date.now() + 3_600_000,
        },
        key,
      );
    }
  } finally {
    await admin.end();
  }

  // The long family's cards, trip and linked WhatsApp, through the real tool and DB code.
  const { db, pool } = createDatabase(appUrl ?? "");
  try {
    const rec = await withSystem(db, (tx) =>
      recordInbound(tx, {
        channel: "whatsapp",
        shard: 0,
        sender,
        channelMessageId: `responsive-${uuidv7()}`,
        text: "hi",
        media: [],
        forwarded: false,
        addressedToRift: true,
        sentAt: new Date(),
      }),
    );
    const ctx = (tainted = false): ToolContext => ({
      db,
      claims: {
        userId: anastasia,
        turnId: uuidv7(),
        conversationId: rec?.conversationId ?? uuidv7(),
        scope: { kind: "private" },
        tainted,
        run: { kind: "interactive" },
      },
      now: new Date(),
      timeZone: "Asia/Singapore",
      triggers: [],
      receipts: [],
      apps: apps(LONG_EMAIL),
      portalUrl: "http://localhost",
    });
    const tools = v1Tools();
    for (const subject of [
      `${WORD} overnight camp: Maximiliantheodor will join on Friday`,
      WORD + WORD,
    ])
      await callTool(
        tools,
        "mail_send",
        {
          to: [`form.teacher.${word}@school.example.com`, `year.head.${word}@school.example.com`],
          subject,
          body: `Dear Ms ${WORD}, ${WORD}${WORD} will join the overnight camp on Friday and needs to leave at 4pm on Saturday for a family event. Thank you, Anastasia`,
        },
        ctx(),
      );
    const made = await callTool(
      tools,
      "trip_save",
      {
        title: fill(`${WORD} family reunion in Penang and Langkawi`, 80),
        starts: day(8),
        ends: day(12),
        summary: fill(
          `Four nights: two in George Town by the ${WORD} heritage hotel, two on Langkawi, a ferry between them and a cable car on the way home. Everyone travels together.`,
          300,
        ),
        budget: { amount: 12400, currency: "SGD" },
        travellers: ["everyone"],
        items: [
          {
            kind: "stay",
            title: fill(
              `${WORD} Heritage Hotel, two connecting family rooms with sea view and breakfast`,
              120,
            ),
            detail: "4 nights",
            day: day(8),
            end_day: day(12),
            price: 3684,
            currency: "SGD",
            cancel_by: day(3),
          },
          { kind: "activity", title: WORD + WORD, day: day(9), time: "09:30", status: "free" },
          {
            kind: "meal",
            title: fill(
              `Dinner at the ${WORD} night market food court, all eight of us, booked for 7pm`,
              120,
            ),
            day: day(9),
            time: "19:00",
            price: 240,
            currency: "SGD",
          },
        ],
        picks: [{ traveller: "Maximiliantheodorbartholomewchristopher", item: WORD + WORD }],
      },
      ctx(),
    );
    if (made.ok) {
      const link = String((made.data as { page?: string }).page ?? "");
      EDGE["longtrip"] = link.split("/").at(-1) ?? "";
      const items = await withUser(db, anastasia, (tx) => tripItems(tx, EDGE["longtrip"] ?? ""));
      EDGE["longtripitem"] = items[0]?.id ?? "";
    } else throw new Error(`long trip seed: ${made.error}`);

    // Linked WhatsApp: twenty groups, names up to WhatsApp's 100 characters.
    const linkId = await withUser(db, anastasia, (tx) =>
      ownWaRequestLink(tx, { method: "qr", whose: "mine" }),
    );
    const sessionId =
      (await withSystem(db, (tx) => gwOwnWaSessions(tx))).find((s) => s.linkId === linkId)
        ?.sessionId ?? "";
    await withSystem(db, (tx) => gwOwnWaLinked(tx, sessionId, sender));
    const groups = Array.from({ length: 20 }, (_, n) => ({
      jid: `1203631${String(n).padStart(8, "0")}@g.us`,
      name:
        n === 0
          ? fill(
              `${WORD} Secondary School, Secondary 3 Express parents (official, announcements only)`,
              100,
            )
          : n === 1
            ? WORD + WORD
            : `Group ${n + 1}`,
      size: 20 + n * 11,
    }));
    await withSystem(db, (tx) => gwOwnWaChatsSync(tx, sessionId, groups));
    const chats = await withUser(db, anastasia, (tx) => ownWaChatsMine(tx));
    await withUser(db, anastasia, (tx) =>
      ownWaSetPicked(
        tx,
        linkId,
        chats.slice(0, 8).map((c) => c.id),
      ),
    );
    await withSystem(db, (tx) =>
      gwOwnWaIngest(tx, sessionId, {
        jid: groups[0]?.jid ?? jid(0),
        waId: `responsive-${uuidv7()}`,
        sender: `Ms ${WORD}`,
        fromMe: false,
        text: `${WORD} ${WORD}`,
        sentAt: new Date(Date.now() - 3_600_000),
      }),
    );
    EDGE["longlink"] = linkId;
  } finally {
    await pool.end();
  }
  EDGE["longschool"] = childKeys([longChild]).get(longChild.id) ?? "";
  EDGE["longhousehold"] = longHousehold;
}
