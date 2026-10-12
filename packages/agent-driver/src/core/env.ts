/**
 * Child-process environment for the CLIs, built from an explicit allowlist (ADR-0016 §2a).
 *
 * rocky-proxy spawned with the full `process.env`, and seeded `ANTHROPIC_API_KEY` from it. In a box
 * that is how a stray key silently replaces the user's own plan, so here nothing is inherited unless
 * it is named below, and provider credentials are removed last, after caller extras are applied, so
 * no caller can put one back.
 */

/** Inherited from the box agent's environment when present. Nothing else is. */
export const ENV_ALLOWLIST: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TMPDIR",
  // Egress goes through the host's allowlisting proxy (ADR-0016 §7).
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

/** Locale variables (`LC_ALL`, `LC_CTYPE`, ...) are inherited by prefix. */
const ALLOWED_PREFIXES: readonly string[] = ["LC_"];

/**
 * Always removed, whatever their source. The first three are the ADR's required list; the rest are
 * other ways to make the CLI bill or authenticate as someone other than the signed-in user.
 */
export const STRIPPED_ENV: readonly string[] = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "OPENAI_BASE_URL",
];

export interface ChildEnvOptions {
  /** The box agent's environment. Defaults to `process.env`. */
  base?: NodeJS.ProcessEnv | undefined;
  /** Provider config directory variables, e.g. `{ CLAUDE_CONFIG_DIR: '/workspace/.claude' }`. */
  set?: Record<string, string> | undefined;
  /** Extra variables from the caller. Applied before stripping. */
  extra?: Record<string, string> | undefined;
}

export function buildChildEnv(options: ChildEnvOptions = {}): NodeJS.ProcessEnv {
  const base = options.base ?? process.env;
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (ENV_ALLOWLIST.includes(key) || ALLOWED_PREFIXES.some((p) => key.startsWith(p))) {
      env[key] = value;
    }
  }
  Object.assign(env, options.extra ?? {}, options.set ?? {});
  for (const key of STRIPPED_ENV) delete env[key];
  return env;
}

/** Environment for the Claude Code CLI: config dir set, auto-memory and auto-update off. */
export function claudeEnv(
  configDir: string,
  options: Omit<ChildEnvOptions, "set"> = {},
): NodeJS.ProcessEnv {
  return buildChildEnv({
    ...options,
    set: {
      CLAUDE_CONFIG_DIR: configDir,
      // ADR-0016 §5: the CLI's own memory is off; lasting memory goes through the toolhost.
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      // The box image pins the CLI version; it must not update itself.
      DISABLE_AUTOUPDATER: "1",
      // Rift exposes a dozen MCP tools; deferring them behind ToolSearch only adds a model
      // round-trip to every turn (measured 2026-10-12: ~2 s). Load them all up front.
      ENABLE_TOOL_SEARCH: "false",
    },
  });
}

/** Environment for the Codex CLI: `CODEX_HOME` set. */
export function codexEnv(
  codexHome: string,
  options: Omit<ChildEnvOptions, "set"> & { set?: Record<string, string> | undefined } = {},
): NodeJS.ProcessEnv {
  return buildChildEnv({ ...options, set: { ...options.set, CODEX_HOME: codexHome } });
}
