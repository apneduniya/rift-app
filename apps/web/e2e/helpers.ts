import { normalizeLinkCode, uuidv7 } from "@rift/core";
import { hashCode } from "@rift/db";
import { type BrowserContext, expect, type Page } from "@playwright/test";
import pg from "pg";

/**
 * Shared steps for the portal's end-to-end tests. Fictional people only (example.com, +999).
 *
 * WhatsApp: against the dev stack (scripts/dev/up.sh) the code is sent from the WhatsApp
 * simulator and the gateway links it. Against a portal on its own (no gateway), set
 * RIFT_E2E_DATABASE_URL (the migration role) and RIFT_E2E_CODE_HASH_KEY (the portal's
 * CODE_HASH_KEY): the test then links the number in the database the way the gateway does.
 */
export const shots = process.env["RIFT_SHOTS"];
export const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};

export function watchCsp(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text());
  });
  return violations;
}

/** The development stand-in for Google's or Microsoft's account picker. */
export async function fakeSignIn(
  page: Page,
  input: { name: string; email: string; unverified?: boolean },
): Promise<void> {
  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  await page.getByLabel("Name").fill(input.name);
  await page.getByLabel(/^Email/).fill(input.email);
  if (input.unverified) await page.getByLabel(/doesn.t vouch/).check();
  await page.getByRole("button", { name: "Next", exact: true }).click();
}

/** Sends the prefilled link message: from the simulator, or straight to the database. */
export async function sendLinkMessage(page: Page, context: BrowserContext): Promise<void> {
  const bubble = page.getByText(/Hi Otie, link my family\. Code OT-[0-9A-Z]{4}-[0-9A-Z]{4}/);
  await expect(bubble).toBeVisible();
  const text = (await bubble.textContent()) ?? "";
  const dbUrl = process.env["RIFT_E2E_DATABASE_URL"];
  const key = process.env["RIFT_E2E_CODE_HASH_KEY"];
  if (dbUrl && key) {
    const code = normalizeLinkCode(/OT-([0-9A-Z]{4}-[0-9A-Z]{4})/.exec(text)?.[1] ?? "");
    const client = new pg.Client({ connectionString: dbUrl });
    await client.connect();
    try {
      const phone = `+9995${Math.floor(Math.random() * 1e7)}`;
      const r = await client.query(
        "select * from app_private.link_whatsapp($1, 'whatsapp', $2, $3)",
        [hashCode(code ?? "", key), phone, uuidv7()],
      );
      expect(r.rows[0]?.outcome).toBe("linked");
    } finally {
      await client.end();
    }
    return;
  }
  const link = await page.getByRole("link", { name: "Open WhatsApp" }).getAttribute("href");
  const sim = await context.newPage();
  await sim.goto(link ?? "");
  const composer = sim.locator("textarea");
  await expect(composer).toHaveValue(/link my family/);
  await composer.press("Enter");
  await expect(sim.locator("section").getByText(/Your number is linked/)).toBeVisible({
    timeout: 20_000,
  });
  await sim.close();
}
