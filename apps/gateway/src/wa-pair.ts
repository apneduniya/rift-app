/**
 * Links Rift's WhatsApp number to the gateway (ADR-0002), by QR or by pairing code:
 *
 *   pnpm --filter @rift/gateway wa:pair -- --qr
 *   pnpm --filter @rift/gateway wa:pair -- --code +<the number being linked>
 *
 * Takes the shard's lease first and refuses if a gateway holds it (a waiting, unpaired gateway does
 * not). Saves the encrypted credentials in Postgres and exits; a running gateway picks them up
 * within a few seconds, once the lease is free. See docs/engineering/whatsapp-live.md.
 */
import { parseArgs } from "node:util";
import { createAuthState, isPaired, type WhatsAppConnectionState } from "@rift/channels";
import QRCode from "qrcode";
import { cliAdapter, openStore, say } from "./whatsapp/cli.js";

const TIMEOUT_MS = 5 * 60_000;

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: { qr: { type: "boolean" }, code: { type: "string" } },
});
if (Boolean(values.qr) === Boolean(values.code)) {
  say("Usage: wa:pair -- --qr   or   wa:pair -- --code +<number being linked>");
  process.exit(2);
}
const phone = values.code?.replace(/[\s()-]/g, "");
if (phone !== undefined && !/^\+\d{6,15}$/.test(phone)) {
  say("--code needs the number in E.164 form, e.g. +99912345678");
  process.exit(2);
}

const { store, close } = await openStore();
if (isPaired((await createAuthState(store)).state.creds)) {
  say("This number is already paired. To link again: wa:unpair first, then wa:pair.");
  await close();
  process.exit(1);
}
// Start clean: a half-finished earlier attempt would make Baileys try to log in instead of pair.
await store.clear();

const { promise: done, resolve: finish } = Promise.withResolvers<boolean>();
// Ctrl-C still cleans up: nothing half-paired is kept, and the lease is given back.
process.once("SIGINT", () => {
  say("Cancelled.");
  finish(false);
});

const onState = (s: WhatsAppConnectionState) => {
  if (s.status === "open") finish(true);
  else if (s.status === "reconnecting" && s.code === 515) say("Linked; restarting the connection…");
  else if (["logged_out", "replaced", "forbidden"].includes(s.status)) {
    say(`WhatsApp closed the connection (${s.status}).`);
    finish(false);
  }
};
const onQr = (qr: string) => {
  void QRCode.toString(qr, { type: "terminal", small: true }).then((art) => {
    say("\nOn the phone: WhatsApp > Settings > Linked devices > Link a device, then scan:\n");
    say(art);
  });
};
const { adapter, authState } = await cliAdapter(store, onState, values.qr ? onQr : undefined);
await adapter.start(() => Promise.resolve());

if (phone) {
  const code = await adapter.requestPairingCode(phone);
  say(
    `\nPairing code: ${code.slice(0, 4)}-${code.slice(4)}\n` +
      "On the phone: WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead, and type it.\n",
  );
}

const timer = setTimeout(() => {
  say("Timed out waiting for the phone.");
  finish(false);
}, TIMEOUT_MS);
const ok = (await done) && isPaired(authState.state.creds);
clearTimeout(timer);
if (ok) await adapter.flushCreds();
await adapter.stop();
// Clear a failed attempt before the lease goes, so a waiting gateway never sees half a pairing.
if (!ok) await store.clear();
await close();
say(
  ok
    ? "Paired. Credentials are saved (encrypted); a running gateway picks them up within a few seconds."
    : "Not paired. Nothing was kept; try again.",
);
process.exit(ok ? 0 : 1);
