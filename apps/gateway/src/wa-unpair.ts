/**
 * Unlinks Rift's WhatsApp number and forgets its stored auth state:
 *
 *   pnpm --filter @rift/gateway wa:unpair
 *
 * Refuses while a gateway holds the shard's lease: stop the gateway first. If WhatsApp can't be reached,
 * the stored state is still cleared; remove the device under Linked devices on the phone.
 */
import { createAuthState, isPaired, type WhatsAppConnectionState } from "@rift/channels";
import { cliAdapter, openStore, say } from "./whatsapp/cli.js";

const CONNECT_TIMEOUT_MS = 30_000;

const { store, close } = await openStore();
let unlinked = false;
if (isPaired((await createAuthState(store)).state.creds)) {
  const { promise: open, resolve: opened } = Promise.withResolvers<boolean>();
  const onState = (s: WhatsAppConnectionState) => {
    if (s.status === "open") opened(true);
    else if (["logged_out", "replaced", "forbidden"].includes(s.status)) opened(false);
  };
  const { adapter } = await cliAdapter(store, onState);
  await adapter.start(() => Promise.resolve());
  const timer = setTimeout(() => opened(false), CONNECT_TIMEOUT_MS);
  if (await open) {
    try {
      await adapter.logout();
      unlinked = true;
    } catch (error: unknown) {
      say(`Logout failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  clearTimeout(timer);
  await adapter.stop();
}
const removed = await store.clear();
await close();
say(
  unlinked
    ? `Unlinked from WhatsApp and cleared the stored auth state (${removed} rows).`
    : `Cleared the stored auth state (${removed} rows). If the device is still listed under ` +
        "WhatsApp > Linked devices on the phone, remove it there.",
);
process.exit(0);
