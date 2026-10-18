import { randomBytes } from "node:crypto";
import { parseMentions } from "../shared/mentions.js";
import type {
  Chat,
  MediaMeta,
  Message,
  Person,
  Presence,
  SimData,
  SystemInfo,
  TickStatus,
} from "../shared/model.js";

export type StateEvent =
  | { type: "person"; person: Person }
  | { type: "chat"; chat: Chat }
  | { type: "message"; message: Message; isNew: boolean }
  | {
      type: "membership";
      chat: Chat;
      system: SystemInfo;
      /** Members before the change, to tell whether Otie was there. */
      before: string[];
    }
  | { type: "presence"; personId: string; presence: Presence }
  /** `emoji` "" = removed. `id` is the reaction's own id, as WhatsApp gives each one. */
  | { type: "reaction"; message: Message; personId: string; emoji: string; id: string }
  /** `id` is unique per edit. */
  | { type: "edited"; message: Message; id: string }
  | { type: "deleted"; message: Message; actorId: string; id: string };

export class SimError extends Error {
  override readonly name = "SimError";
}

const COLORS = ["#d97706", "#2563eb", "#059669", "#db2777", "#7c3aed", "#0891b2", "#65a30d"];
/** The bot persona's name in the simulator (Otie, formerly Rift). */
export const BOT_NAME = "Otie";
const FAKE_PHONE = /^\+999\d{6,12}$/;

const hex = (n: number) => randomBytes(n).toString("hex");
export const newId = (prefix: string) => `${prefix}${hex(6)}`;
/** WhatsApp-looking message id. */
const newMessageId = () => `3EB0${hex(8).toUpperCase()}`;

export interface SendInput {
  chatId: string;
  senderId: string;
  text: string;
  quotedId?: string;
  mentionIds?: string[];
  media?: MediaMeta[];
  forwarded?: boolean;
}

/** All simulator state and the WhatsApp rules over it. No I/O; listeners do the wiring. */
export class SimState {
  private readonly people = new Map<string, Person>();
  private readonly chats = new Map<string, Chat>();
  private readonly messages = new Map<string, Message>();
  private readonly media = new Map<string, MediaMeta>();
  private readonly connected = new Map<string, number>();
  private readonly presence = new Map<string, Presence>();
  private readonly listeners = new Set<(e: StateEvent) => void>();
  readonly riftId: string;

  constructor(data: SimData, riftPhone: string) {
    for (const p of data.people) this.people.set(p.id, p);
    for (const c of data.chats) this.chats.set(c.id, c);
    for (const m of data.messages) this.messages.set(m.id, m);
    for (const m of data.media) this.media.set(m.id, m);
    const rift = data.people.find((p) => p.isRift);
    if (rift) {
      rift.phone = riftPhone;
      // Saved before the rebrand: the bot is Otie now (mentions resolve by name).
      if (rift.name === "Rift") rift.name = BOT_NAME;
      this.riftId = rift.id;
    } else {
      this.riftId = this.createPerson(BOT_NAME, { phone: riftPhone, isRift: true }).id;
    }
  }

  on(listener: (e: StateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  toJSON(): SimData {
    return {
      version: 1,
      people: [...this.people.values()],
      chats: [...this.chats.values()],
      messages: [...this.messages.values()],
      media: [...this.media.values()],
    };
  }

  // ── people ────────────────────────────────────────────────────────────────

  listPeople = (): Person[] => [...this.people.values()];
  listChats = (): Chat[] => [...this.chats.values()];
  listMessages = (chatId?: string): Message[] =>
    [...this.messages.values()].filter((m) => !chatId || m.chatId === chatId);
  person = (id: string): Person | undefined => this.people.get(id);
  personByPhone = (phone: string): Person | undefined =>
    this.listPeople().find((p) => p.phone === phone);
  chat = (id: string): Chat | undefined => this.chats.get(id);
  message = (id: string): Message | undefined => this.messages.get(id);
  mediaMeta = (id: string): MediaMeta | undefined => this.media.get(id);
  rift = (): Person => this.mustPerson(this.riftId);

  createPerson(name: string, opts: { phone?: string; isRift?: boolean } = {}): Person {
    const clean = name.trim();
    if (!clean) throw new SimError("Name is required");
    const phone = opts.phone ?? this.nextPhone();
    if (!FAKE_PHONE.test(phone)) throw new SimError("Simulator numbers must start with +999");
    if (this.personByPhone(phone)) throw new SimError("That number is taken");
    const person: Person = {
      id: newId("p-"),
      name: clean,
      phone,
      color: COLORS[this.people.size % COLORS.length] ?? "#2563eb",
      createdAt: Date.now(),
    };
    if (opts.isRift) person.isRift = true;
    this.people.set(person.id, person);
    this.emit({ type: "person", person });
    return person;
  }

  renamePerson(id: string, name: string): Person {
    const person = this.mustPerson(id);
    if (!name.trim()) throw new SimError("Name is required");
    person.name = name.trim();
    this.emit({ type: "person", person });
    return person;
  }

  private nextPhone(): string {
    let n = 99910000001;
    const taken = new Set(this.listPeople().map((p) => p.phone));
    while (taken.has(`+${n}`)) n++;
    return `+${n}`;
  }

  // ── chats and groups ──────────────────────────────────────────────────────

  /** The 1:1 chat between two people, created on first use (like opening a chat in WhatsApp). */
  directChat(a: string, b: string): Chat {
    this.mustPerson(a);
    this.mustPerson(b);
    if (a === b) throw new SimError("Cannot chat with yourself");
    const existing = this.listChats().find(
      (c) => c.kind === "direct" && c.members.includes(a) && c.members.includes(b),
    );
    if (existing) return existing;
    const now = Date.now();
    const chat: Chat = {
      id: newId("d-"),
      kind: "direct",
      name: "",
      members: [a, b],
      admins: [],
      joined: { [a]: { joinedAt: now, addedBy: null }, [b]: { joinedAt: now, addedBy: null } },
      former: [],
      createdBy: a,
      createdAt: now,
    };
    this.chats.set(chat.id, chat);
    this.emit({ type: "chat", chat });
    return chat;
  }

  createGroup(creatorId: string, name: string, memberIds: string[]): Chat {
    this.mustPerson(creatorId);
    if (!name.trim()) throw new SimError("Group name is required");
    const now = Date.now();
    const chat: Chat = {
      id: newId("g-"),
      kind: "group",
      name: name.trim(),
      members: [creatorId],
      admins: [creatorId],
      joined: { [creatorId]: { joinedAt: now, addedBy: null } },
      former: [],
      createdBy: creatorId,
      createdAt: now,
    };
    this.chats.set(chat.id, chat);
    this.systemMessage(
      chat,
      { action: "created", actorId: creatorId, targetIds: [], name: chat.name },
      [],
    );
    const others = [...new Set(memberIds)].filter((id) => id !== creatorId);
    if (others.length > 0) this.addMembers(chat.id, creatorId, others);
    else this.emit({ type: "chat", chat });
    return chat;
  }

  addMembers(chatId: string, actorId: string, personIds: string[]): Chat {
    const chat = this.mustGroupAdmin(chatId, actorId);
    const added = [...new Set(personIds)].filter((id) => !chat.members.includes(id));
    if (added.length === 0) return chat;
    const before = [...chat.members];
    const now = Date.now();
    for (const id of added) {
      this.mustPerson(id);
      chat.members.push(id);
      chat.joined[id] = { joinedAt: now, addedBy: actorId };
      chat.former = chat.former.filter((f) => f !== id);
    }
    this.systemMessage(chat, { action: "added", actorId, targetIds: added }, before);
    return chat;
  }

  removeMember(chatId: string, actorId: string, personId: string): Chat {
    const chat = this.mustGroupAdmin(chatId, actorId);
    if (personId === actorId) return this.leaveGroup(chatId, actorId);
    if (!chat.members.includes(personId)) throw new SimError("Not a member");
    const before = [...chat.members];
    this.dropMember(chat, personId);
    this.systemMessage(chat, { action: "removed", actorId, targetIds: [personId] }, before);
    return chat;
  }

  leaveGroup(chatId: string, personId: string): Chat {
    const chat = this.mustChat(chatId);
    if (chat.kind !== "group" || !chat.members.includes(personId)) {
      throw new SimError("Not a member of that group");
    }
    const before = [...chat.members];
    this.dropMember(chat, personId);
    // WhatsApp promotes someone when the last admin leaves.
    const first = chat.members[0];
    if (chat.admins.length === 0 && first) chat.admins.push(first);
    this.systemMessage(chat, { action: "left", actorId: personId, targetIds: [personId] }, before);
    return chat;
  }

  renameGroup(chatId: string, actorId: string, name: string): Chat {
    const chat = this.mustChat(chatId);
    if (chat.kind !== "group" || !chat.members.includes(actorId))
      throw new SimError("Not a member");
    if (!name.trim()) throw new SimError("Group name is required");
    chat.name = name.trim();
    this.systemMessage(chat, { action: "renamed", actorId, targetIds: [], name: chat.name }, [
      ...chat.members,
    ]);
    return chat;
  }

  private dropMember(chat: Chat, personId: string): void {
    chat.members = chat.members.filter((m) => m !== personId);
    chat.admins = chat.admins.filter((m) => m !== personId);
    delete chat.joined[personId];
    if (!chat.former.includes(personId)) chat.former.push(personId);
  }

  private systemMessage(chat: Chat, system: SystemInfo, before: string[]): void {
    const message: Message = {
      id: newMessageId(),
      chatId: chat.id,
      senderId: system.actorId,
      text: "",
      mentions: [],
      forwarded: false,
      media: [],
      at: Date.now(),
      status: {},
      system,
    };
    this.messages.set(message.id, message);
    this.emit({ type: "chat", chat });
    this.emit({ type: "message", message, isNew: true });
    if (system.action !== "renamed") this.emit({ type: "membership", chat, system, before });
  }

  // ── messages ──────────────────────────────────────────────────────────────

  registerMedia(meta: MediaMeta): void {
    this.media.set(meta.id, meta);
  }

  sendMessage(input: SendInput): Message {
    const chat = this.mustChat(input.chatId);
    if (!chat.members.includes(input.senderId)) {
      throw new SimError("You can't send messages to this group because you're no longer a member");
    }
    const media = input.media ?? [];
    if (!input.text.trim() && media.length === 0) throw new SimError("Empty message");
    if (input.quotedId && this.messages.get(input.quotedId)?.chatId !== chat.id) {
      throw new SimError("Quoted message is not in this chat");
    }
    const members = chat.members.map((id) => this.mustPerson(id));
    const explicit = (input.mentionIds ?? []).filter((id) => chat.members.includes(id));
    const mentions = [...new Set([...explicit, ...parseMentions(input.text, members)])].filter(
      (id) => id !== input.senderId,
    );
    const status: Record<string, TickStatus> = {};
    for (const id of chat.members) {
      if (id !== input.senderId) status[id] = this.isConnected(id) ? "delivered" : "sent";
    }
    const message: Message = {
      id: newMessageId(),
      chatId: chat.id,
      senderId: input.senderId,
      text: input.text,
      mentions: chat.kind === "group" ? mentions : [],
      forwarded: input.forwarded ?? false,
      media,
      at: Date.now(),
      status,
    };
    if (input.quotedId) message.quotedId = input.quotedId;
    if (input.senderId === this.riftId && chat.kind === "direct" && !this.hasWrittenIn(chat)) {
      message.riftFirstContact = true;
    }
    this.messages.set(message.id, message);
    this.emit({ type: "message", message, isNew: true });
    return message;
  }

  forward(messageId: string, actorId: string, chatIds: string[]): Message[] {
    const original = this.mustMessage(messageId);
    if (original.deleted || original.system) throw new SimError("Cannot forward that message");
    return chatIds.map((chatId) =>
      this.sendMessage({
        chatId,
        senderId: actorId,
        text: original.text,
        media: original.media,
        forwarded: true,
      }),
    );
  }

  deleteMessage(messageId: string, actorId: string): Message {
    const message = this.mustMessage(messageId);
    if (message.senderId !== actorId) throw new SimError("You can only delete your own messages");
    if (message.deleted) return message;
    message.deleted = true;
    message.text = "";
    message.media = [];
    message.mentions = [];
    delete message.reactions;
    this.emit({ type: "message", message, isNew: false });
    this.emit({ type: "deleted", message, actorId, id: newMessageId() });
    return message;
  }

  /**
   * Sets the actor's reaction to a message ("" removes it). One reaction per person, like
   * WhatsApp; members only. Returns the reaction's own id.
   */
  react(messageId: string, actorId: string, emoji: string): string {
    const message = this.mustMessage(messageId);
    const chat = this.mustChat(message.chatId);
    if (!chat.members.includes(actorId)) throw new SimError("Not a member of this chat");
    if (message.deleted || message.system) throw new SimError("Cannot react to that message");
    if (emoji !== "" && !/^\p{RGI_Emoji}$/v.test(emoji)) throw new SimError("One emoji only");
    const reactions = { ...message.reactions };
    if (emoji === "") {
      if (!(actorId in reactions)) return newMessageId();
      delete reactions[actorId];
    } else {
      if (reactions[actorId] === emoji) return newMessageId();
      reactions[actorId] = emoji;
    }
    if (Object.keys(reactions).length > 0) message.reactions = reactions;
    else delete message.reactions;
    const id = newMessageId();
    this.emit({ type: "message", message, isNew: false });
    this.emit({ type: "reaction", message, personId: actorId, emoji, id });
    return id;
  }

  /** The sender changes the text (or caption) of their own message. */
  editMessage(messageId: string, actorId: string, text: string): Message {
    const message = this.mustMessage(messageId);
    if (message.senderId !== actorId) throw new SimError("You can only edit your own messages");
    if (message.deleted || message.system || message.forwarded) {
      throw new SimError("Cannot edit that message");
    }
    if (!text.trim()) throw new SimError("Empty message");
    if (text === message.text) return message;
    const chat = this.mustChat(message.chatId);
    const members = chat.members.map((id) => this.mustPerson(id));
    message.text = text;
    message.mentions =
      chat.kind === "group" ? parseMentions(text, members).filter((id) => id !== actorId) : [];
    message.editedAt = Date.now();
    this.emit({ type: "message", message, isNew: false });
    this.emit({ type: "edited", message, id: newMessageId() });
    return message;
  }

  /** Blue ticks for everything in the chat the reader hasn't read yet. */
  markRead(chatId: string, readerId: string, messageIds?: string[]): Message[] {
    const ids = messageIds ? new Set(messageIds) : undefined;
    return this.bumpStatus(readerId, "read", (m) => m.chatId === chatId && (!ids || ids.has(m.id)));
  }

  // ── connections and presence ─────────────────────────────────────────────

  isConnected = (personId: string): boolean => (this.connected.get(personId) ?? 0) > 0;

  /** A browser tab (or the bot) started or stopped acting as `personId`. */
  setConnected(personId: string, delta: 1 | -1): void {
    const n = Math.max(0, (this.connected.get(personId) ?? 0) + delta);
    this.connected.set(personId, n);
    if (delta === 1 && n === 1) this.bumpStatus(personId, "delivered", () => true);
    // Otie's "online" is only what the bot sets (ban hygiene); people are online while connected.
    if (personId !== this.riftId) this.setPresence(personId, n > 0);
    else if (n === 0) this.setPresence(personId, false);
  }

  setPresence(personId: string, online: boolean): void {
    const prev = this.presence.get(personId);
    if (prev?.online === online) return;
    const presence: Presence = online ? { online } : { online, lastSeen: Date.now() };
    this.presence.set(personId, presence);
    this.emit({ type: "presence", personId, presence });
  }

  presenceOf = (personId: string): Presence => this.presence.get(personId) ?? { online: false };
  presenceAll = (): Record<string, Presence> => Object.fromEntries(this.presence);

  private bumpStatus(personId: string, to: TickStatus, match: (m: Message) => boolean): Message[] {
    const changed: Message[] = [];
    for (const m of this.messages.values()) {
      const cur = m.status[personId];
      if (!cur || cur === to || cur === "read" || !match(m)) continue;
      m.status[personId] = to;
      changed.push(m);
      this.emit({ type: "message", message: m, isNew: false });
    }
    return changed;
  }

  private hasWrittenIn(chat: Chat): boolean {
    for (const m of this.messages.values()) {
      if (m.chatId === chat.id && m.senderId !== this.riftId && !m.system) return true;
    }
    return false;
  }

  private emit(e: StateEvent): void {
    for (const l of this.listeners) l(e);
  }

  private mustPerson(id: string): Person {
    const p = this.people.get(id);
    if (!p) throw new SimError("Unknown person");
    return p;
  }

  private mustChat(id: string): Chat {
    const c = this.chats.get(id);
    if (!c) throw new SimError("Unknown chat");
    return c;
  }

  private mustMessage(id: string): Message {
    const m = this.messages.get(id);
    if (!m) throw new SimError("Unknown message");
    return m;
  }

  private mustGroupAdmin(chatId: string, actorId: string): Chat {
    const chat = this.mustChat(chatId);
    if (chat.kind !== "group") throw new SimError("Not a group");
    if (!chat.admins.includes(actorId)) throw new SimError("Only group admins can do that");
    return chat;
  }
}
