import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { uuidv7 } from "@rift/core";
import { signTurnToken } from "@rift/tools";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";
import { fakeSignIn, shot, watchCsp } from "./helpers";

/**
 * The family Vault end to end (ADR-0025), run by `pnpm e2e:vault` (scripts/e2e/vault.sh): a
 * production build of the portal (its CSP applies), the vault service, the real worker with local
 * browser runners, and the fake MIMS/SLS. A parent saves a child's login on /vault/add (the form
 * posts to the vault service, so a CSP form-action block fails here), Otie signs in once to check
 * it, and the two login checks of Flow E1 are done: Singpass approved on the fake phone, and an
 * SMS code typed on /vault/check/:id (posted to the vault service too). Fictional people only.
 */
const dbUrl = process.env["RIFT_E2E_DATABASE_URL"];
const phoneUrl = process.env["RIFT_E2E_PHONE_URL"] ?? "";
const toolhostUrl = process.env["RIFT_E2E_TOOLHOST_URL"] ?? "";
const turnKey = process.env["RIFT_E2E_TURN_TOKEN_KEY"] ?? "";
test.skip(
  !dbUrl || !phoneUrl || !toolhostUrl || !turnKey,
  "run through scripts/e2e/vault.sh (pnpm e2e:vault)",
);
test.setTimeout(240_000);
// A failure keeps its trace (CI uploads apps/web/test-results): #17 timed out once with no clue
// which stage was slow.
test.use({ trace: "retain-on-failure" });

/** Prints how far into the test each stage ended, so a slow run's log shows where the time went. */
function stageTimer(): (stage: string) => void {
  const start = Date.now();
  return (stage) =>
    void process.stdout.write(
      `vault e2e: ${stage} at ${((Date.now() - start) / 1000).toFixed(1)} s\n`,
    );
}

const run = Math.random().toString(36).slice(2, 7);
const [AARAV_PW, MIRA_PW, DEV_PW] = ["Fake-Sim-Pass-1", "Fake-Sim-Pass-2", "Fake-Sim-Pass-3"];

async function sql<T = Record<string, unknown>>(
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end();
  }
}

/** Maya has finished sign-up, has a WhatsApp chat with Otie, and three children. */
async function seedFamily(email: string) {
  const [maya] = await sql<{ user_id: string; household_id: string }>(
    `select m.user_id, m.household_id from app.user_emails e
     join app.household_members m on m.user_id = e.user_id where e.email = $1`,
    [email],
  );
  if (!maya) throw new Error("Maya has no family");
  const phone = `+9997${Math.floor(Math.random() * 1e7)}`;
  await sql("update app.users set status = 'active', onboarding_step = null where id = $1", [
    maya.user_id,
  ]);
  await sql(
    "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
    [uuidv7(), maya.user_id, phone],
  );
  const conversationId = uuidv7();
  await sql(
    "insert into app.conversations (id, channel, external_chat_id, user_id, last_message_at) values ($1, 'whatsapp', $2, $3, now())",
    [conversationId, phone, maya.user_id],
  );
  for (const name of ["Aarav", "Mira", "Dev"])
    await sql(
      "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', $3)",
      [uuidv7(), maya.household_id, name],
    );
  return { ...maya, conversationId };
}

/**
 * What a turn in Maya's chat does when the model asks for a portal read: a `tools/call` to the
 * toolhost over MCP with a turn token, so it runs through the policy and `runTool` (ADR-0010).
 */
async function modelCalls(
  claims: { userId: string; conversationId: string },
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const turnId = uuidv7();
  await sql("insert into app.turns (id, user_id, conversation_id) values ($1, $2, $3)", [
    turnId,
    claims.userId,
    claims.conversationId,
  ]);
  const token = await signTurnToken(
    {
      userId: claims.userId,
      turnId,
      conversationId: claims.conversationId,
      scope: { kind: "private" },
      tainted: false,
      run: { kind: "interactive" },
    },
    turnKey,
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${toolhostUrl}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "vault-e2e", version: "0" });
  await client.connect(transport as unknown as Transport);
  try {
    const r = await client.callTool({ name, arguments: args });
    const content = r.content as Array<{ type: string; text?: string }>;
    // The tool's result as the model gets it (outside content comes fenced in <untrusted>).
    return content.map((c) => c.text ?? "").join("\n");
  } finally {
    await client.close();
  }
}

/** Saves a MIMS login for `child` through the real form (posted to the vault service). */
async function addLogin(page: Page, child: string, username: string, password: string) {
  await page.goto("/vault");
  await page.getByRole("link", { name: "Add a login" }).first().click();
  await expect(page.getByRole("heading", { name: "Whose login?" })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: child, exact: true }).click();
  await expect(page.getByRole("heading", { name: `Which portal is ${child}'s?` })).toBeVisible();
  await page.getByRole("link", { name: /^MIMS/ }).click();
  await expect(page.getByRole("heading", { name: `Add ${child}'s MIMS login` })).toBeVisible();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Save" }).click();
  // Back from the vault service: a blocked form-action never gets here.
  await expect(page).toHaveURL(/\/vault\?saved=/);
  await expect(
    page.getByText("Otie asks you before it uses a login for the first time"),
  ).toBeVisible();
}

/** A login's row on the Vault page ("MIMS · for Mira"). */
const section = (page: Page, child: string) =>
  page
    .getByRole("region", { name: "School logins" })
    .getByRole("listitem")
    .filter({ hasText: `· for ${child}` });

/** Reloads /vault until `child`'s login shows `text` (the worker runs the read meanwhile). */
async function waitOnVault(page: Page, child: string, text: string | RegExp) {
  await expect(async () => {
    await page.goto("/vault");
    await expect(section(page, child)).toContainText(text, { timeout: 1_000 });
  }).toPass({ timeout: 150_000, intervals: [2_000] });
}

test("Vault: save, sign-in check, Singpass and SMS-code login checks (Flow E1)", async ({
  page,
  context,
}) => {
  const mark = stageTimer();
  const csp = watchCsp(page);
  const email = `maya.vault.${run}@example.com`;
  await page.goto("/signin");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Maya Chauhan", email });
  const maya = await seedFamily(email);

  // 1. Save Aarav's login; Otie signs in once to check it.
  await addLogin(page, "Aarav", "aarav_k@students.example.edu.sg", AARAV_PW);
  await expect(section(page, "Aarav")).toContainText("aa•••@students.example.edu.sg");
  await waitOnVault(page, "Aarav", "Signs in");
  mark("1. Aarav's login checked");
  await shot(page, "vault-1");

  // 2. Mira's portal asks for Singpass: the check reaches Maya's chat and her Vault page.
  await addLogin(page, "Mira", "mira_k@students.example.edu.sg", MIRA_PW);
  await waitOnVault(page, "Mira", "Needs a login check");
  mark("2. Mira's check opened");
  const [message] = await sql<{ text: string }>(
    `select o.payload->>'text' as text from app.outbox_messages o
     where o.user_id = $1 and o.idempotency_key like 'vault-check:%'`,
    [maya.user_id],
  );
  expect(message?.text).toMatch(/^MIMS wants a login check before Otie can read Mira's work\./);
  expect(message?.text).toMatch(/\/vault\/check\/[0-9a-f-]{36}/);
  await section(page, "Mira").getByRole("link", { name: "Do the login check" }).click();
  await expect(page.getByRole("heading", { name: "One step needs you" })).toBeVisible();
  await expect(
    page.getByText("MIMS wants a Singpass check on Mira's account before Otie can read it."),
  ).toBeVisible();
  await expect(page.getByText("Open the Singpass app on your phone")).toBeVisible();
  const phone = await context.newPage();
  await phone.goto(phoneUrl);
  await phone.getByRole("button", { name: "Approve" }).click();
  await phone.close();
  mark("2. Singpass approved on the phone");
  // The check page refreshes itself once the read carries on.
  await expect(page.getByRole("heading", { name: "All done" })).toBeVisible({
    timeout: 60_000,
  });
  mark("2. Mira's check page says All done");
  await waitOnVault(page, "Mira", "Signs in");
  mark("2. Mira's login checked");

  // 3. Dev's portal sends an SMS code: Maya types it on the check page (posted to the vault).
  await addLogin(page, "Dev", "dev_k@students.example.edu.sg", DEV_PW);
  await waitOnVault(page, "Dev", "Needs a login check");
  mark("3. Dev's check opened");
  await section(page, "Dev").getByRole("link", { name: "Do the login check" }).click();
  await expect(page.getByLabel("Code")).toBeVisible();
  const sms = await context.newPage();
  await sms.goto(phoneUrl);
  const code =
    /your code is (\d{6})/.exec((await sms.locator("body").textContent()) ?? "")?.[1] ?? "";
  await sms.close();
  expect(code).toMatch(/^\d{6}$/);
  await page.getByLabel("Code").fill(code);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page).toHaveURL(/\/vault\/check\/[0-9a-f-]{36}\?sent=1$/);
  await expect(page.getByRole("heading", { name: "All done" })).toBeVisible({
    timeout: 60_000,
  });
  await waitOnVault(page, "Dev", "Signs in");
  mark("3. Dev's login checked");
  await shot(page, "vault-2");

  // 4. The model asks to read Aarav's SLS: a card (vault.use asks first), answered on Approvals;
  //    the toolhost runs the read through the policy, the worker reads, Maya is told.
  const asked = await modelCalls(
    { userId: maya.user_id, conversationId: maya.conversationId },
    "school_portal_read",
    { child: "Aarav", platform: "mims" },
  );
  expect(asked).toContain("needs_approval");
  await page.goto("/approvals");
  await expect(page.getByText("Use Aarav's MIMS login to read SLS")).toBeVisible();
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(async () => {
    const reads = await sql<{ state: string; text: string | null }>(
      `select t.state, o.payload->>'text' as text from app.browser_tasks t
       join app.vault_items i on i.id = t.item_id
       join app.household_members m on m.id = i.member_id
       left join app.outbox_messages o on o.idempotency_key = 'browser-task:' || t.id::text
       where t.purpose = 'read' and m.display_name = 'Aarav' and t.household_id = $1`,
      [maya.household_id],
    );
    expect(reads).toEqual([{ state: "done", text: expect.stringMatching(/^Read Aarav's MIMS: /) }]);
  }).toPass({ timeout: 120_000, intervals: [2_000] });
  mark("4. Aarav's SLS read done");

  // 5. With "Always for this site" (a site grant for Aarav's login), the next model read runs at
  //    once through `runTool`, and the outside content it returns taints the rest of the turn.
  const [aaravLogin] = await sql<{ id: string }>(
    `select i.id from app.vault_items i join app.household_members m on m.id = i.member_id
     where m.display_name = 'Aarav' and i.household_id = $1`,
    [maya.household_id],
  );
  await sql(
    `insert into app.grants (id, user_id, capability, kind, scope, account, expires_at, created_via)
     values ($1, $2, 'vault.use', 'site', $3::jsonb, $4, now() + interval '90 days', 'card')`,
    [
      uuidv7(),
      maya.user_id,
      JSON.stringify({ site: "https://vle.learning.moe.edu.sg" }),
      aaravLogin?.id,
    ],
  );
  const granted = await modelCalls(
    { userId: maya.user_id, conversationId: maya.conversationId },
    "school_portal_read",
    { child: "Aarav", platform: "mims" },
  );
  expect(granted).not.toContain("needs_approval");
  expect(granted).toContain("<untrusted");
  const [turn] = await sql<{ tainted: boolean }>(
    "select tainted_at is not null as tainted from app.turns where user_id = $1 order by id desc limit 1",
    [maya.user_id],
  );
  expect(turn?.tainted).toBe(true);

  // 6. No password or code is stored anywhere.
  await page.goto("/vault");
  await expect(page.getByRole("region", { name: "Activity" })).toContainText(
    "Otie used Aarav's MIMS for you: read",
  );
  for (const secret of [AARAV_PW, MIRA_PW, DEV_PW, code]) {
    const hits = await sql<{ hit: string }>(
      `select c.table_name || '.' || c.column_name as hit from information_schema.columns c
       where c.table_schema = 'app' and c.data_type in ('text', 'jsonb', 'character varying')
`,
    );
    for (const { hit } of hits) {
      const [table, column] = hit.split(".");
      const found = await sql(
        `select 1 from app."${table}" where "${column}"::text like $1 limit 1`,
        [`%${secret}%`],
      );
      expect(found, `${secret} in ${hit}`).toEqual([]);
    }
  }
  expect(csp).toEqual([]);
});

/** Priya (seeded in the simulator and the database) sends Otie one message; Otie's replies. */
async function sayInSim(text: string, waitMs = 30_000): Promise<string[]> {
  const ws = new WebSocket(process.env["RIFT_E2E_SIM_URL"] ?? "");
  const replies: string[] = [];
  let chatId = "";
  let rift = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => (replies.length ? resolve() : reject(new Error("no reply"))),
      waitMs,
    );
    ws.addEventListener("message", (raw) => {
      const e = JSON.parse(String(raw.data)) as Record<string, unknown> & {
        type: string;
        people?: Array<{ id: string; name: string }>;
        message?: { chatId: string; senderId: string; text: string };
      };
      if (e.type === "snapshot") {
        const me = e.people?.find((p) => p.name === "Priya")?.id;
        rift = String(e["riftId"]);
        ws.send(JSON.stringify({ type: "act", personId: me }));
        ws.send(JSON.stringify({ type: "chat.direct", requestId: "c", withId: rift }));
      } else if (e.type === "result" && e["requestId"] === "c") {
        chatId = String(e["id"]);
        ws.send(JSON.stringify({ type: "send", chatId, text }));
      } else if (
        e.type === "message" &&
        e.message?.chatId === chatId &&
        e.message.senderId === rift
      ) {
        replies.push(e.message.text);
        clearTimeout(timer);
        resolve();
      }
    });
  });
  ws.close();
  return replies;
}

test("a password pasted into WhatsApp is refused and never stored", async () => {
  test.skip(!process.env["RIFT_E2E_SIM_URL"], "needs the simulator and gateway (pnpm e2e:vault)");
  const canary = `Tiger#${run}x`;
  const replies = await sayInSim(`Aarav's SLS password is ${canary}`);
  expect(replies[0]).toMatch(/^I don't take passwords or codes in chat, so I've removed it/);
  expect(replies[0]).toContain("/vault/add");
  const stored = await sql<{ text: string }>(
    "select text from app.messages where text like 'Aarav''s SLS password is%' order by created_at desc limit 1",
  );
  expect(stored[0]?.text).toBe("Aarav's SLS password is [hidden: password]");
  const anywhere = await sql<{ hit: string }>(
    `select c.table_name || '.' || c.column_name as hit from information_schema.columns c
     where c.table_schema = 'app' and c.data_type in ('text', 'jsonb', 'character varying')`,
  );
  for (const { hit } of anywhere) {
    const [table, column] = hit.split(".");
    const found = await sql(
      `select 1 from app."${table}" where "${column}"::text like $1 limit 1`,
      [`%${canary}%`],
    );
    expect(found, `${canary} in ${hit}`).toEqual([]);
  }
});
