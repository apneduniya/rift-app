import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { uuidv7 } from "@rift/core";
import { decrypt, encrypt, type KeyProvider } from "@rift/crypto";
import {
  type Database,
  VaultError,
  vaultCheckView,
  vaultFill,
  vaultStoreItem,
  vaultVerifyItem,
  withSystem,
  withUser,
} from "@rift/db";
import {
  type FormClaims,
  PLATFORMS,
  usernameHint,
  verifyCheckToken,
  verifyFormToken,
  verifyTaskToken,
} from "@rift/vault";
import { z } from "zod";

/**
 * The vault service (ADR-0017 as built): the only process that holds the vault key, so the only
 * place a saved password exists in clear, and only in memory, for the length of one request.
 *
 * Two plaintext paths, nothing else:
 * - `POST /logins`: the add-login form on the portal posts here directly (a plain HTML form, so
 *   the portal's servers never receive the password). The form carries a token the portal signed
 *   for the signed-in parent; this service verifies it, encrypts, and stores through
 *   `vault_store_item` as that parent (the database re-checks they are a parent and whose login
 *   it is, and burns the token's nonce). It answers with a redirect to a fixed portal path.
 * - `POST /fill`: the browser runner, with the task token the worker signed for one task, gets
 *   that task's login, for exactly the login's origin, while the task is live and the family's
 *   Vault is not paused (`vault_fill`). Every fill is a "use" in the activity log.
 * - Login checks (Flow E1) that need a typed one-time code: the check page posts the code here
 *   (`POST /checks/code`, with a check token the portal signed after the database confirmed the
 *   check is that parent's and still waiting), and the task's runner collects it once
 *   (`POST /check-code`, task token). The code is held in this process's memory only, for at
 *   most {@link CODE_TTL_MS}, and never written anywhere.
 *
 * Nothing here logs a request body, a username or a password; errors are short codes.
 */
export interface VaultServiceOptions {
  db: Database;
  keys: KeyProvider;
  /** Shared with the portal (VAULT_FORM_KEY). */
  formKey: string;
  /** Shared with the worker (VAULT_TASK_KEY). */
  taskKey: string;
  /** The portal's public URL; the only place this service redirects to, and the only form origin. */
  portalUrl: string;
  log?: (line: string) => void;
  now?: () => number;
}

const MAX_BODY = 8 * 1024;
/** How long a typed check code waits for its runner. */
export const CODE_TTL_MS = 5 * 60_000;

const CodeFormSchema = z.object({
  token: z.string().min(1).max(4096),
  code: z
    .string()
    .transform((c) => c.replace(/\s+/g, ""))
    .pipe(z.string().regex(/^[0-9A-Za-z]{4,10}$/)),
});

export const context = (householdId: string, itemId: string) => ({
  table: "vault_items",
  household_id: householdId,
  item_id: itemId,
});

const LoginFormSchema = z.object({
  token: z.string().min(1).max(4096),
  username: z.string().max(200).optional(),
  password: z.string().max(200).optional(),
});

const FillBodySchema = z.strictObject({ origin: z.string().min(1).max(200) });

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(res: ServerResponse, status: number, json: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(json));
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  res.end();
}

export function createVaultService(opts: VaultServiceOptions): Server {
  const portal = new URL(opts.portalUrl);
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((l: string) => process.stdout.write(`${l}\n`));

  /** Typed check codes by task id, in memory only. */
  const codes = new Map<string, { code: string; until: number }>();
  const sweepCodes = () => {
    for (const [k, v] of codes) if (v.until <= now()) codes.delete(k);
  };

  const back = (claims: Pick<FormClaims, "returnTo"> | null, query: Record<string, string>) => {
    const url = new URL(claims?.returnTo ?? "/vault", portal);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    return url.toString();
  };

  async function saveLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // A form from anywhere but the portal is refused before the token is even read.
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== portal.origin) throw new HttpError(403, "origin");
    const type = req.headers["content-type"] ?? "";
    if (!type.startsWith("application/x-www-form-urlencoded")) throw new HttpError(415, "type");
    const form = LoginFormSchema.safeParse(
      Object.fromEntries(new URLSearchParams(await body(req))),
    );
    if (!form.success) return redirect(res, back(null, { error: "invalid" }));
    let claims: FormClaims;
    try {
      claims = await verifyFormToken(form.data.token, opts.formKey, now());
    } catch {
      return redirect(res, back(null, { error: "expired" }));
    }
    const platform = PLATFORMS[claims.platform];
    const username = form.data.username?.trim() ?? "";
    const password = form.data.password ?? "";
    let envelope: string | null = null;
    let hint: string | null = null;
    if (!platform.noPassword) {
      if (username.length === 0 || password.length === 0)
        return redirect(res, back(claims, { error: "missing", add: claims.memberId }));
      envelope = await encrypt(
        opts.keys,
        JSON.stringify({ u: username, p: password }),
        context(claims.householdId, claims.itemId),
      );
      hint = usernameHint(username);
    }
    try {
      const outcome = await withUser(opts.db, claims.userId, (tx) =>
        vaultStoreItem(tx, {
          id: claims.itemId,
          nonce: claims.nonce,
          householdId: claims.householdId,
          memberId: claims.memberId,
          platform: claims.platform,
          origin: claims.origin,
          label: claims.label,
          usernameHint: hint,
          envelope,
          useBy: claims.useBy,
        }),
      );
      log(JSON.stringify({ event: "vault_login_saved", outcome, platform: claims.platform }));
      // Sign in once to check it (ADR-0017 scope), where Otie has a reader for the portal. A
      // failure here never undoes the save: the Vault page just shows no check.
      if (envelope && platform.reader)
        await withUser(opts.db, claims.userId, (tx) =>
          vaultVerifyItem(tx, claims.itemId, uuidv7()),
        ).catch(() => log(JSON.stringify({ event: "vault_verify_not_queued" })));
      return redirect(res, back(claims, { saved: claims.itemId }));
    } catch (error) {
      if (error instanceof VaultError) return redirect(res, back(claims, { error: error.reason }));
      throw error;
    }
  }

  async function fill(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    let claims;
    try {
      claims = await verifyTaskToken(token, opts.taskKey, now());
    } catch {
      throw new HttpError(401, "token");
    }
    let parsed;
    try {
      parsed = FillBodySchema.parse(JSON.parse(await body(req)));
    } catch {
      throw new HttpError(400, "invalid");
    }
    // The runner asks for the origin its page is on; it must be the login's own.
    if (parsed.origin !== claims.origin) throw new HttpError(403, "origin");
    const found = await withSystem(opts.db, (tx) =>
      vaultFill(tx, { taskId: claims.taskId, itemId: claims.itemId, origin: parsed.origin }),
    );
    if (!found.ok) {
      log(JSON.stringify({ event: "vault_fill_refused", refusal: found.refusal }));
      return send(res, 403, { refusal: found.refusal });
    }
    const plain = await decrypt(
      opts.keys,
      found.envelope,
      context(found.householdId, claims.itemId),
    );
    const { u, p } = JSON.parse(plain) as { u: string; p: string };
    log(JSON.stringify({ event: "vault_fill" }));
    send(res, 200, { username: u, password: p });
  }

  async function checkCode(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== portal.origin) throw new HttpError(403, "origin");
    const type = req.headers["content-type"] ?? "";
    if (!type.startsWith("application/x-www-form-urlencoded")) throw new HttpError(415, "type");
    const raw = Object.fromEntries(new URLSearchParams(await body(req)));
    let claims;
    try {
      claims = await verifyCheckToken(String(raw["token"] ?? ""), opts.formKey, now());
    } catch {
      return redirect(res, new URL("/vault", portal).toString());
    }
    const page = new URL(`/vault/check/${claims.checkId}`, portal);
    const form = CodeFormSchema.safeParse(raw);
    if (!form.success) {
      page.searchParams.set("error", "code");
      return redirect(res, page.toString());
    }
    // The database decides whether this parent still owes this check.
    const check = await withUser(opts.db, claims.userId, (tx) =>
      vaultCheckView(tx, claims.checkId),
    ).catch(() => null);
    if (!check || check.state !== "waiting" || check.taskId !== claims.taskId) {
      page.searchParams.set("error", "over");
      return redirect(res, page.toString());
    }
    sweepCodes();
    codes.set(claims.taskId, { code: form.data.code, until: now() + CODE_TTL_MS });
    log(JSON.stringify({ event: "vault_check_code" }));
    page.searchParams.set("sent", "1");
    return redirect(res, page.toString());
  }

  async function collectCode(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = req.headers.authorization ?? "";
    let claims;
    try {
      claims = await verifyTaskToken(
        auth.startsWith("Bearer ") ? auth.slice(7) : "",
        opts.taskKey,
        now(),
      );
    } catch {
      throw new HttpError(401, "token");
    }
    sweepCodes();
    const found = codes.get(claims.taskId);
    if (!found) return send(res, 200, { code: null });
    codes.delete(claims.taskId);
    send(res, 200, { code: found.code });
  }

  return createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://vault").pathname;
    const run = async () => {
      if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true });
      if (req.method === "POST" && path === "/logins") return saveLogin(req, res);
      if (req.method === "POST" && path === "/fill") return fill(req, res);
      if (req.method === "POST" && path === "/checks/code") return checkCode(req, res);
      if (req.method === "POST" && path === "/check-code") return collectCode(req, res);
      throw new HttpError(404, "not_found");
    };
    run().catch((error: unknown) => {
      if (error instanceof HttpError) return send(res, error.status, { error: error.code });
      log(
        JSON.stringify({
          event: "vault_error",
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
      send(res, 500, { error: "internal" });
    });
  });
}
