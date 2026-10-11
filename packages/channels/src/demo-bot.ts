/**
 * The dev demo bot behind `pnpm --filter @rift/channels live` (real WhatsApp) and `sim-bot`
 * (simulator). It exercises the channel layer, not the agent: numbered choices, the reply-first
 * gate, media download, group addressing. Dev and test only; never deployed.
 */
import { ReplyFirstViolation } from "./errors.js";
import { parseChoiceReply } from "./render.js";
import { mayMessage, type SendDecision } from "./reply-first.js";
import type { ChannelAdapter, Choice, InboundEvent, SendTarget } from "./types.js";

/** What the bot needs from an adapter; `BaileysAdapter` and `SimulatorAdapter` both fit. */
export interface DemoBotChannel {
  send: ChannelAdapter["send"];
  downloadMedia(handle: string): Promise<Buffer>;
}

export interface DemoBotOptions {
  shard: number;
  /** An identity that has never written to Rift; `probe` must be blocked from messaging it. */
  probeTo: string;
  log?: (line: string) => void;
}

export const DEMO_MENU: readonly Choice[] = [
  { id: "swim", label: "Ava swim Fri 4pm" },
  { id: "chess", label: "Leo chess Tue 5pm" },
  { id: "bins", label: "Bin day Thu" },
];

const mask = (id: string) => (id.length > 4 ? `…${id.slice(-4)}` : id);

export class DemoBot {
  /** Identities (people or groups) that have written to Rift; the harness's reply-first ledger. */
  private readonly messagedUs = new Set<string>();
  private readonly pendingMenu = new Set<string>();
  private readonly log: (line: string) => void;

  constructor(private readonly opts: DemoBotOptions) {
    this.log = opts.log ?? (() => undefined);
  }

  /** Pass to the adapter as its `canMessage` gate. */
  readonly canMessage = (t: SendTarget): Promise<SendDecision> =>
    Promise.resolve(
      mayMessage({ hasMessagedRift: this.messagedUs.has(t.groupId ?? t.to), optedOut: false }),
    );

  /** The adapter's `onInbound` handler. */
  handlerFor(channel: DemoBotChannel): (ev: InboundEvent) => Promise<void> {
    return (ev) => this.handle(channel, ev);
  }

  private async handle(channel: DemoBotChannel, ev: InboundEvent): Promise<void> {
    const who = ev.groupId ?? ev.from;
    this.messagedUs.add(who);
    const media = ev.media.map((m) => (m.voice ? "voice" : m.kind)).join(",") || "-";
    this.log(
      `[inbound] from=${mask(ev.from)} kind=${ev.fromKind ?? "phone"} group=${ev.groupId ? mask(ev.groupId) : "-"} ` +
        `addressed=${ev.addressedToRift} forwarded=${ev.forwarded} media=${media} ` +
        `reply=${ev.replyToMessageId ? "yes" : "no"} text=${JSON.stringify(ev.text.slice(0, 80))}`,
    );
    if (ev.groupId && !ev.addressedToRift) {
      this.log("  (group message not addressed to Rift: no reply)");
      return;
    }
    const reply = async (text: string, choices?: readonly Choice[]) => {
      const target: SendTarget = ev.groupId
        ? { channel: ev.channel, shard: this.opts.shard, to: ev.from, groupId: ev.groupId }
        : { channel: ev.channel, shard: this.opts.shard, to: ev.from };
      const message = choices ? { text, choices: [...choices], multiSelect: true } : { text };
      const { messageId } = await channel.send(target, message, `${ev.messageId}:reply`);
      this.log(`[sent] ${mask(messageId)} → ${mask(ev.groupId ?? ev.from)}`);
    };

    // Strip "@<digits>" mentions so "@99900000000 menu" works in groups.
    const text = ev.text
      .replace(/@\+?\d{6,15}/g, "")
      .trim()
      .toLowerCase();
    if (this.pendingMenu.has(who)) {
      const picked = parseChoiceReply(text, DEMO_MENU, true);
      if (picked) {
        this.pendingMenu.delete(who);
        const labels = DEMO_MENU.filter((c) => picked.includes(c.id)).map((c) => c.label);
        return reply(picked.length ? `Saved: ${labels.join("; ")}.` : "Okay, nothing saved.");
      }
    }
    if (text === "menu") {
      this.pendingMenu.add(who);
      return reply("From your calendar I found 3 things. Keep which?", DEMO_MENU);
    }
    if (text === "probe") return reply(await this.probe(channel, ev));
    if (ev.media.length > 0) {
      const sizes = await Promise.all(
        ev.media.map((m) =>
          channel.downloadMedia(m.handle).then(
            (b) => `${m.voice ? "voice note" : m.kind} ${b.length} bytes`,
            () => `${m.kind} (download failed)`,
          ),
        ),
      );
      return reply(`Got it: ${sizes.join(", ")}${ev.text ? ` — caption "${ev.text}"` : ""}.`);
    }
    return reply(
      `I read: "${ev.text}"${ev.forwarded ? " (forwarded)" : ""}${ev.replyToMessageId ? " (a reply)" : ""}. Try: menu · probe · send a voice note or photo.`,
    );
  }

  private async probe(channel: DemoBotChannel, ev: InboundEvent): Promise<string> {
    try {
      await channel.send(
        { channel: ev.channel, shard: this.opts.shard, to: this.opts.probeTo },
        { text: "should never send" },
        `${ev.messageId}:probe`,
      );
      return "PROBLEM: a message to a stranger was allowed.";
    } catch (error) {
      return error instanceof ReplyFirstViolation
        ? "Reply-first works: messaging someone who never wrote to Rift was blocked."
        : `Unexpected error: ${String(error)}`;
    }
  }
}
