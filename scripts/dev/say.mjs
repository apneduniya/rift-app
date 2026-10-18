// Dev helper: act as a fake person in the WhatsApp simulator, send Otie a message, print replies.
//   node scripts/dev/say.mjs Priya "hello" [waitSeconds]
import { createRequire } from "node:module";

const WebSocket = createRequire(new URL("../../apps/wa-sim/package.json", import.meta.url))("ws");
const out = (line) => process.stdout.write(`${line}\n`);
const [name, text, wait = "90"] = process.argv.slice(2);
const ws = new WebSocket("ws://localhost:4800/ui");
let me, rift, chatId;
const t0 = Date.now();
ws.on("message", (raw) => {
  const e = JSON.parse(raw.toString());
  if (e.type === "snapshot") {
    me = e.people.find((p) => p.name === name)?.id;
    rift = e.riftId;
    ws.send(JSON.stringify({ type: "act", personId: me }));
    ws.send(JSON.stringify({ type: "chat.direct", requestId: "c", withId: rift }));
  } else if (e.type === "result" && e.requestId === "c") {
    chatId = e.id;
    ws.send(JSON.stringify({ type: "send", chatId, text }));
    out(`[${name}] ${text}`);
  } else if (e.type === "message" && e.message.chatId === chatId && e.message.senderId === rift) {
    out(`[Otie +${((Date.now() - t0) / 1000).toFixed(1)}s] ${e.message.text}`);
  } else if (
    e.type === "typing" &&
    e.chatId === chatId &&
    e.personId === rift &&
    e.state === "composing"
  ) {
    out(`[Otie is typing…]`);
  } else if (e.type === "error") out(`[error] ${e.message}`);
});
setTimeout(() => process.exit(0), Number(wait) * 1000);
