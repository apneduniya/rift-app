/* oxlint-disable no-console -- these tests stand in for libsignal writing to the console */
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorCause, guardConsole, quietBaileysLogger, redact } from "./logging.js";

// +999 is an unassigned country code: never a real person (AGENTS.md).
const PN = "99900000001@s.whatsapp.net";
const LID = "123456789012345@lid";

describe("redact", () => {
  it("removes JIDs and numbers from Baileys' own message text", () => {
    // Verbatim shape of a Baileys rc14 warning (Signal/lid-mapping.js).
    expect(redact(`Invalid LID-PN mapping: ${LID}, ${PN}`)).toBe(
      "Invalid LID-PN mapping: <jid>, <jid>",
    );
    expect(redact("Invalid entry for 99900000001:3@s.whatsapp.net (pair not resolved)")).toBe(
      "Invalid entry for <jid> (pair not resolved)",
    );
    expect(redact("group 120363000000000001@g.us and +99900000001")).toBe("group <jid> and <n>");
    expect(redact("timed out waiting for message")).toBe("timed out waiting for message");
  });
});

describe("quietBaileysLogger", () => {
  it("passes on redacted warnings and errors only, never the objects", () => {
    const lines: string[] = [];
    const logger = quietBaileysLogger((l) => lines.push(l));
    logger.info({ jid: PN }, "opened connection to WA");
    logger.warn({ jid: PN, text: "hello" }, `Invalid LID-PN mapping: ${LID}, ${PN}`);
    expect(lines).toEqual(["baileys warn: Invalid LID-PN mapping: <jid>, <jid>"]);
    expect(lines.join("\n")).not.toContain("99900000001");
  });

  it("counts decrypt, own-LID and transaction failures with a fixed cause", () => {
    const lines: string[] = [];
    const problems: string[] = [];
    const logger = quietBaileysLogger(
      (l) => lines.push(l),
      (p, cause) => problems.push(`${p}:${cause}`),
    );
    logger.error({ error: new Error("Bad MAC") }, "transaction failed, rolling back");
    logger.error(
      { key: { remoteJid: PN }, err: new Error(`No session record for ${PN}`), sender: PN },
      "failed to decrypt message",
    );
    logger.error({ error: new Error("boom"), lid: LID }, "Failed to create own LID session");
    expect(problems).toEqual([
      "transaction_failure:bad_mac",
      "decrypt_failure:no_session",
      "own_lid_session_failure:Error",
    ]);
    expect(lines[1]).toBe(
      'baileys error: failed to decrypt message {"event":"decrypt_failure","cause":"no_session"}',
    );
    expect(lines.join("\n")).not.toMatch(/99900000001|123456789012345/);
  });
});

describe("errorCause", () => {
  it("maps known errors to fixed categories and never echoes free text", () => {
    const boom = Object.assign(new Error("Connection Closed"), { output: { statusCode: 428 } });
    expect(errorCause({ err: boom })).toBe("connection_closed");
    expect(errorCause({ err: { message: "x", output: { statusCode: 408 } } })).toBe("status_408");
    expect(errorCause({ error: new Error("Key used already or never filled") })).toBe(
      "missing_prekey",
    );
    expect(errorCause({ err: new TypeError(`odd ${PN}`) })).toBe("TypeError");
    expect(errorCause({})).toBe("unknown");
  });
});

describe("guardConsole", () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it("drops libsignal's session dumps and keeps only redacted warning text", () => {
    const lines: string[] = [];
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    restore = guardConsole((l) => lines.push(l));
    const session = { currentRatchet: { ephemeralKeyPair: { privKey: Buffer.from([1, 2, 3]) } } };
    // What libsignal 6.0.0 session_record.js / session_cipher.js print.
    console.info("Closing session:", session);
    console.log("Opening session:", session);
    console.warn("Closing open session in favor of incoming prekey bundle");
    console.error("Session error:Error: Bad MAC", "Error: Bad MAC\n    at stack");
    console.warn("Session already closed", session);
    console.error({ privKey: "secret" });
    restore();
    restore = undefined;
    write.mockRestore();
    expect(lines).toEqual([
      "console warn: Closing open session in favor of incoming prekey bundle",
      "console error: Session error:Error: Bad MAC",
      "console warn: Session already closed",
    ]);
    expect(write).not.toHaveBeenCalled();
  });
});
