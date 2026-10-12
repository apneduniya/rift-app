import { timingSafeEqual } from "node:crypto";
import {
  SIM_CLOSE,
  SIM_PROTOCOL_VERSION,
  type SimBotCommand,
  type SimBotEvent,
  type SimBotMessage,
  type SimMembershipEvent,
} from "@rift/channels/simulator-protocol";
import type { WebSocket } from "ws";
import { fromWireText, toWireText } from "../shared/mentions.js";
import type { Message, Person, TickStatus } from "../shared/model.js";
import type { Logger } from "./log.js";
import { SimError, type SimState, type StateEvent } from "./state.js";
import type { SimStore } from "./store.js";

const HELLO_TIMEOUT_MS = 5_000;

const sameToken = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export interface BotHubOptions {
  state: SimState;
  store: SimStore;
  token: string;
  log: Logger;
  onTyping: (chatId: string, personId: string, state: "composing" | "paused") => void;
}

/** The `/bot` endpoint: one bot at a time logs in as Rift and sees what Rift's phone would. */
export class BotHub {
  private bot: WebSocket | undefined;
  /** Last statuses seen for Rift's own messages, to emit receipts only on change. */
  private readonly receipts = new Map<string, Record<string, TickStatus>>();

  constructor(private readonly opts: BotHubOptions) {
    opts.state.on((e) => this.onState(e));
  }

  get connected(): boolean {
    return this.bot !== undefined;
  }

  accept(ws: WebSocket): void {
    let authed = false;
    const timer = setTimeout(
      () => ws.close(SIM_CLOSE.unauthorized, "hello timeout"),
      HELLO_TIMEOUT_MS,
    );
    ws.on("message", (raw) => {
      let cmd: SimBotCommand;
      try {
        cmd = JSON.parse(String(raw)) as SimBotCommand;
      } catch {
        return this.send(ws, { type: "error", code: "bad_json", message: "Invalid JSON" });
      }
      if (!authed) {
        clearTimeout(timer);
        if (cmd.type !== "hello") return ws.close(SIM_CLOSE.unauthorized, "hello first");
        if (cmd.protocol !== SIM_PROTOCOL_VERSION) {
          return ws.close(SIM_CLOSE.badVersion, `protocol ${SIM_PROTOCOL_VERSION} only`);
        }
        if (typeof cmd.token !== "string" || !sameToken(cmd.token, this.opts.token)) {
          this.opts.log("bot: rejected login (bad token)");
          return ws.close(SIM_CLOSE.unauthorized, "bad token");
        }
        authed = true;
        return this.login(ws);
      }
      try {
        this.handle(ws, cmd);
      } catch (error) {
        const requestId = "requestId" in cmd ? cmd.requestId : undefined;
        const message = error instanceof Error ? error.message : String(error);
        const code = error instanceof SimError ? "rejected" : "internal";
        this.send(ws, { type: "error", code, message, ...(requestId ? { requestId } : {}) });
      }
    });
    ws.on("close", () => {
      clearTimeout(timer);
      if (this.bot !== ws) return;
      this.bot = undefined;
      this.opts.state.setConnected(this.opts.state.riftId, -1);
      this.opts.log("bot: disconnected");
    });
  }

  private login(ws: WebSocket): void {
    const { state } = this.opts;
    const previous = this.bot;
    if (previous) {
      this.bot = undefined;
      state.setConnected(state.riftId, -1);
      previous.close(SIM_CLOSE.replaced, "another bot logged in as Rift");
    }
    this.bot = ws;
    const rift = state.rift();
    const chats = state
      .listChats()
      .filter((c) => c.members.includes(rift.id))
      .map((c) => ({
        id: c.id,
        kind: c.kind,
        name: c.kind === "group" ? c.name : this.otherName(c.members, rift.id),
        members: c.members.map((id) => state.person(id)?.phone ?? ""),
      }));
    this.send(ws, { type: "welcome", protocol: SIM_PROTOCOL_VERSION, self: this.ref(rift), chats });
    // Messages that arrived while Rift was offline are delivered now, like a phone coming online.
    const backlog = state
      .listMessages()
      .filter((m) => m.status[rift.id] === "sent" && !m.system && !m.deleted)
      .toSorted((a, b) => a.at - b.at);
    for (const m of backlog) this.send(ws, { type: "message", message: this.toBot(m, true) });
    state.setConnected(rift.id, 1);
    this.opts.log(`bot: logged in as Rift (${backlog.length} queued message(s) delivered)`);
  }

  private handle(ws: WebSocket, cmd: SimBotCommand): void {
    const { state } = this.opts;
    const riftId = state.riftId;
    switch (cmd.type) {
      case "hello":
        return;
      case "send": {
        const chat = cmd.chatId ? state.chat(cmd.chatId) : this.directTo(cmd.to);
        if (!chat) throw new SimError("Unknown chat");
        const members = chat.members.map((id) => state.person(id)).filter((p) => p !== undefined);
        const mentioned = members.filter((p) => (cmd.mentions ?? []).includes(p.phone));
        const message = state.sendMessage({
          chatId: chat.id,
          senderId: riftId,
          text: fromWireText(cmd.text, mentioned),
          mentionIds: mentioned.map((p) => p.id),
          ...(cmd.quotedId ? { quotedId: cmd.quotedId } : {}),
        });
        // Start every recipient at "sent" so an instant "delivered" (recipient online) is reported.
        this.receipts.set(
          message.id,
          Object.fromEntries(Object.keys(message.status).map((id) => [id, "sent" as const])),
        );
        this.send(ws, {
          type: "ack",
          requestId: cmd.requestId,
          messageId: message.id,
          chatId: chat.id,
        });
        return this.emitReceipts(ws, message);
      }
      case "typing":
        if (state.chat(cmd.chatId)?.members.includes(riftId)) {
          this.opts.onTyping(cmd.chatId, riftId, cmd.state);
        }
        return;
      case "presence":
        return state.setPresence(riftId, cmd.state === "available");
      case "read":
        state.markRead(cmd.chatId, riftId, cmd.messageIds);
        return;
      case "media.get":
        return void this.sendMedia(ws, cmd.requestId, cmd.mediaId);
      case "group.leave":
        state.leaveGroup(cmd.chatId, riftId);
        return this.send(ws, { type: "ack", requestId: cmd.requestId, chatId: cmd.chatId });
      case "react": {
        const chat = cmd.chatId ? state.chat(cmd.chatId) : this.directTo(cmd.to);
        if (!chat) throw new SimError("Unknown chat");
        if (state.message(cmd.messageId)?.chatId !== chat.id) {
          throw new SimError("That message is not in this chat");
        }
        const id = state.react(cmd.messageId, riftId, cmd.emoji);
        return this.send(ws, {
          type: "ack",
          requestId: cmd.requestId,
          messageId: id,
          chatId: chat.id,
        });
      }
    }
  }

  private directTo(phone: string | undefined) {
    const { state } = this.opts;
    const person = phone ? state.personByPhone(phone) : undefined;
    if (!person) throw new SimError("That number is not on the simulator");
    return state.directChat(state.riftId, person.id);
  }

  private async sendMedia(ws: WebSocket, requestId: string, mediaId: string): Promise<void> {
    const { state, store } = this.opts;
    const meta = state.mediaMeta(mediaId);
    const visible = state
      .listMessages()
      .some((m) => m.media.some((x) => x.id === mediaId) && this.riftIn(m));
    const data = meta && visible ? await store.getMedia(mediaId) : null;
    if (!meta || !data) {
      return this.send(ws, {
        type: "error",
        requestId,
        code: "not_found",
        message: "No such media",
      });
    }
    this.send(ws, {
      type: "media",
      requestId,
      mimeType: meta.mimeType,
      dataBase64: data.toString("base64"),
    });
  }

  private onState(e: StateEvent): void {
    const ws = this.bot;
    if (!ws) return;
    const riftId = this.opts.state.riftId;
    if (e.type === "message") {
      const m = e.message;
      if (e.isNew && !m.system && m.senderId !== riftId && riftId in m.status) {
        this.send(ws, { type: "message", message: this.toBot(m, false) });
      } else if (!e.isNew && m.senderId === riftId) {
        this.emitReceipts(ws, m);
      }
    } else if (e.type === "reaction" || e.type === "edited" || e.type === "deleted") {
      this.onChange(ws, e);
    } else if (e.type === "membership") {
      if (!e.before.includes(riftId) && !e.chat.members.includes(riftId)) return;
      const phone = (id: string) => this.opts.state.person(id)?.phone ?? "";
      const event: SimMembershipEvent = {
        chatId: e.chat.id,
        chatName: e.chat.name,
        action: e.system.action === "renamed" ? "added" : e.system.action,
        actor: phone(e.system.actorId),
        participants: e.system.targetIds.map(phone),
        members: e.chat.members.map(phone),
        timestamp: Date.now(),
      };
      this.send(ws, { type: "membership", event });
    }
  }

  /** Reactions, edits and deletes by others, in chats Rift is in. Not queued while offline. */
  private onChange(
    ws: WebSocket,
    e: Extract<StateEvent, { type: "reaction" | "edited" | "deleted" }>,
  ): void {
    const { state } = this.opts;
    const riftId = state.riftId;
    const m = e.message;
    const chat = state.chat(m.chatId);
    if (!chat?.members.includes(riftId) || m.system) return;
    if (e.type === "reaction") {
      const from = state.person(e.personId);
      const author = state.person(m.senderId);
      if (!from || !author || e.personId === riftId) return;
      return this.send(ws, {
        type: "reaction",
        reaction: {
          id: e.id,
          chatId: chat.id,
          chatKind: chat.kind,
          from: this.ref(from),
          messageId: m.id,
          messageSenderPhone: author.phone,
          emoji: e.emoji,
          timestamp: Date.now(),
        },
      });
    }
    if (m.senderId === riftId) return;
    if (e.type === "edited") {
      return this.send(ws, { type: "edited", editId: e.id, message: this.toBot(m, false) });
    }
    const from = state.person(m.senderId);
    if (!from) return;
    this.send(ws, {
      type: "deleted",
      deletion: {
        id: e.id,
        chatId: chat.id,
        chatKind: chat.kind,
        from: this.ref(from),
        messageId: m.id,
        timestamp: Date.now(),
      },
    });
  }

  private emitReceipts(ws: WebSocket, m: Message): void {
    const seen = this.receipts.get(m.id) ?? {};
    for (const [who, status] of Object.entries(m.status)) {
      if (seen[who] === status) continue;
      const by = this.opts.state.person(who)?.phone;
      if (by) this.send(ws, { type: "receipt", chatId: m.chatId, messageId: m.id, by, status });
    }
    this.receipts.set(m.id, { ...m.status });
  }

  private riftIn(m: Message): boolean {
    const chat = this.opts.state.chat(m.chatId);
    const riftId = this.opts.state.riftId;
    return Boolean(chat && (chat.members.includes(riftId) || chat.former.includes(riftId)));
  }

  private toBot(m: Message, offline: boolean): SimBotMessage {
    const { state } = this.opts;
    const chat = state.chat(m.chatId);
    const sender = state.person(m.senderId);
    if (!chat || !sender) throw new Error("dangling message");
    const mentioned = m.mentions.map((id) => state.person(id)).filter((p) => p !== undefined);
    const out: SimBotMessage = {
      id: m.id,
      chatId: chat.id,
      chatKind: chat.kind,
      from: this.ref(sender),
      text: toWireText(m.text, mentioned),
      mentions: mentioned.map((p) => p.phone),
      forwarded: m.forwarded,
      media: m.media.map((x) => ({ ...x })),
      timestamp: m.at,
    };
    if (chat.kind === "group") out.chatName = chat.name;
    const quoted = m.quotedId ? state.message(m.quotedId) : undefined;
    const quotedBy = quoted ? state.person(quoted.senderId) : undefined;
    if (quoted && quotedBy) out.quoted = { id: quoted.id, senderPhone: quotedBy.phone };
    if (offline) out.offline = true;
    return out;
  }

  private ref = (p: Person) => ({ id: p.id, phone: p.phone, name: p.name });

  private otherName(members: string[], self: string): string {
    const other = members.find((id) => id !== self);
    return (other && this.opts.state.person(other)?.name) || "";
  }

  private send(ws: WebSocket, event: SimBotEvent): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  }
}
