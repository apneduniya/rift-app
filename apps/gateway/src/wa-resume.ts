/**
 * Clears the halt marker a gateway stored after WhatsApp closed the connection for good
 * (440 replaced, 403 forbidden, 401 logged out), so the gateway connects again:
 *
 *   pnpm --filter @rift/gateway wa:resume
 *
 * Only after a human has checked why it stopped (docs/engineering/whatsapp-live.md). After a 401
 * the creds are dead: re-pair with wa:unpair and wa:pair instead. The pairing is left alone.
 */
import { HALT_KEY, haltMessage, readHalt } from "./whatsapp/halt.js";
import { openStore, say } from "./whatsapp/cli.js";

const { store, close } = await openStore();
const halt = await readHalt(store);
if (!halt) {
  say("Not halted; nothing to clear.");
} else {
  say(`Was: ${haltMessage(halt).replace(/^whatsapp: /, "")}`);
  await store.delete([HALT_KEY]);
  say(
    halt.status === "logged_out"
      ? "Cleared. The device was logged out, so the gateway will fail again: re-pair (wa:unpair, wa:pair)."
      : "Cleared. A running gateway reconnects within a few seconds.",
  );
}
await close();
process.exit(0);
