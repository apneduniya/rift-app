import type { WebSocket } from "ws";
import type { UiCommand, UiEvent } from "../shared/ui-protocol.js";
import { SimError, type SimState, type StateEvent } from "./state.js";

interface Client {
  ws: WebSocket;
  /** The fake person this tab is acting as. Each tab can be someone different. */
  actingAs: string | undefined;
}

/** The `/ui` endpoint for browser tabs. Everyone sees the whole (fictional) world; tabs filter. */
export class UiHub {
  private readonly clients = new Set<Client>();

  constructor(private readonly state: SimState) {
    state.on((e) => this.onState(e));
  }

  accept(ws: WebSocket): void {
    const client: Client = { ws, actingAs: undefined };
    this.clients.add(client);
    const s = this.state;
    this.send(client, {
      type: "snapshot",
      people: s.listPeople(),
      chats: s.listChats(),
      messages: s.listMessages(),
      presence: s.presenceAll(),
      riftId: s.riftId,
    });
    ws.on("message", (raw) => {
      try {
        this.handle(client, JSON.parse(String(raw)) as UiCommand);
      } catch (error) {
        const message = error instanceof SimError ? error.message : "Something went wrong";
        this.send(client, { type: "error", message });
      }
    });
    ws.on("close", () => {
      this.clients.delete(client);
      if (client.actingAs) this.state.setConnected(client.actingAs, -1);
    });
  }

  typing(chatId: string, personId: string, state: "composing" | "paused"): void {
    this.broadcast({ type: "typing", chatId, personId, state });
  }

  private handle(client: Client, cmd: UiCommand): void {
    const s = this.state;
    const me = () => {
      if (!client.actingAs) throw new SimError("Pick who you are first");
      return client.actingAs;
    };
    switch (cmd.type) {
      case "act": {
        if (cmd.personId === s.riftId) throw new SimError("Rift is played by the bot connection");
        if (!s.person(cmd.personId)) throw new SimError("Unknown person");
        if (client.actingAs === cmd.personId) return;
        const prev = client.actingAs;
        client.actingAs = cmd.personId;
        s.setConnected(cmd.personId, 1);
        if (prev) s.setConnected(prev, -1);
        return;
      }
      case "person.create": {
        const person = s.createPerson(cmd.name);
        return this.send(client, { type: "result", requestId: cmd.requestId, id: person.id });
      }
      case "person.rename":
        if (cmd.id === s.riftId) throw new SimError("Rift's name is fixed");
        s.renamePerson(cmd.id, cmd.name);
        return;
      case "chat.direct": {
        const chat = s.directChat(me(), cmd.withId);
        return this.send(client, { type: "result", requestId: cmd.requestId, id: chat.id });
      }
      case "group.create": {
        const chat = s.createGroup(me(), cmd.name, cmd.memberIds);
        return this.send(client, { type: "result", requestId: cmd.requestId, id: chat.id });
      }
      case "group.add":
        s.addMembers(cmd.chatId, me(), cmd.personIds);
        return;
      case "group.remove":
        s.removeMember(cmd.chatId, me(), cmd.personId);
        return;
      case "group.leave":
        s.leaveGroup(cmd.chatId, me());
        return;
      case "group.rename":
        s.renameGroup(cmd.chatId, me(), cmd.name);
        return;
      case "send": {
        const media = (cmd.mediaIds ?? []).map((id) => {
          const meta = s.mediaMeta(id);
          if (!meta) throw new SimError("Upload not found");
          return meta;
        });
        s.sendMessage({
          chatId: cmd.chatId,
          senderId: me(),
          text: cmd.text,
          media,
          ...(cmd.quotedId ? { quotedId: cmd.quotedId } : {}),
          ...(cmd.mentionIds ? { mentionIds: cmd.mentionIds } : {}),
        });
        this.typing(cmd.chatId, me(), "paused");
        return;
      }
      case "forward":
        s.forward(cmd.messageId, me(), cmd.chatIds);
        return;
      case "delete":
        s.deleteMessage(cmd.messageId, me());
        return;
      case "react":
        s.react(cmd.messageId, me(), cmd.emoji);
        return;
      case "edit":
        s.editMessage(cmd.messageId, me(), cmd.text);
        return;
      case "typing":
        if (s.chat(cmd.chatId)?.members.includes(me())) this.typing(cmd.chatId, me(), cmd.state);
        return;
      case "read":
        s.markRead(cmd.chatId, me());
        return;
    }
  }

  private onState(e: StateEvent): void {
    switch (e.type) {
      case "person":
        return this.broadcast({ type: "person", person: e.person });
      case "chat":
        return this.broadcast({ type: "chat", chat: e.chat });
      case "message":
        return this.broadcast({ type: "message", message: e.message });
      case "presence":
        return this.broadcast({ type: "presence", personId: e.personId, presence: e.presence });
      case "membership":
      case "reaction":
      case "edited":
      case "deleted":
        return; // the "message" event already carries the change
    }
  }

  private broadcast(event: UiEvent): void {
    const data = JSON.stringify(event);
    for (const c of this.clients) if (c.ws.readyState === c.ws.OPEN) c.ws.send(data);
  }

  private send(client: Client, event: UiEvent): void {
    if (client.ws.readyState === client.ws.OPEN) client.ws.send(JSON.stringify(event));
  }
}
