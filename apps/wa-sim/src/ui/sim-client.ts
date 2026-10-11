import { useCallback, useEffect, useReducer, useRef } from "react";
import type { Chat, MediaMeta, Message, Person, Presence } from "../shared/model.js";
import type { UiCommand, UiEvent } from "../shared/ui-protocol.js";

export interface SimView {
  ready: boolean;
  online: boolean;
  riftId: string;
  people: Record<string, Person>;
  chats: Record<string, Chat>;
  messages: Record<string, Message>;
  presence: Record<string, Presence>;
  /** chatId → personId → typing since (ms). */
  typing: Record<string, Record<string, number>>;
  error: string | undefined;
}

const initial: SimView = {
  ready: false,
  online: false,
  riftId: "",
  people: {},
  chats: {},
  messages: {},
  presence: {},
  typing: {},
  error: undefined,
};

type Action =
  { type: "event"; event: UiEvent } | { type: "online"; online: boolean } | { type: "clearError" };

const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

function reduce(s: SimView, a: Action): SimView {
  if (a.type === "online") return { ...s, online: a.online };
  if (a.type === "clearError") return { ...s, error: undefined };
  const e = a.event;
  switch (e.type) {
    case "snapshot":
      return {
        ...s,
        ready: true,
        riftId: e.riftId,
        people: byId(e.people),
        chats: byId(e.chats),
        messages: byId(e.messages),
        presence: e.presence,
      };
    case "person":
      return { ...s, people: { ...s.people, [e.person.id]: e.person } };
    case "chat":
      return { ...s, chats: { ...s.chats, [e.chat.id]: e.chat } };
    case "message": {
      const typing = { ...s.typing, [e.message.chatId]: { ...s.typing[e.message.chatId] } };
      delete typing[e.message.chatId]?.[e.message.senderId];
      return { ...s, typing, messages: { ...s.messages, [e.message.id]: e.message } };
    }
    case "presence":
      return { ...s, presence: { ...s.presence, [e.personId]: e.presence } };
    case "typing": {
      const chat = { ...s.typing[e.chatId] };
      if (e.state === "composing") chat[e.personId] = Date.now();
      else delete chat[e.personId];
      return { ...s, typing: { ...s.typing, [e.chatId]: chat } };
    }
    case "error":
      return { ...s, error: e.message };
    case "result":
      return s;
  }
}

/** Live connection to the simulator; reconnects and re-sends the acting person. */
export function useSim(actingAs: string | undefined) {
  const [view, dispatch] = useReducer(reduce, initial);
  const ws = useRef<WebSocket | undefined>(undefined);
  const acting = useRef(actingAs);
  const waiters = useRef(new Map<string, (id: string) => void>());

  useEffect(() => {
    let stop = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const sock = new WebSocket(`${proto}://${location.host}/ui`);
      ws.current = sock;
      sock.addEventListener("open", () => {
        dispatch({ type: "online", online: true });
        if (acting.current) sock.send(JSON.stringify({ type: "act", personId: acting.current }));
      });
      sock.addEventListener("message", (m: MessageEvent<string>) => {
        const event = JSON.parse(m.data) as UiEvent;
        if (event.type === "result") {
          waiters.current.get(event.requestId)?.(event.id);
          waiters.current.delete(event.requestId);
        }
        dispatch({ type: "event", event });
      });
      sock.addEventListener("close", () => {
        dispatch({ type: "online", online: false });
        if (!stop) retry = setTimeout(connect, 1000);
      });
    };
    connect();
    return () => {
      stop = true;
      if (retry) clearTimeout(retry);
      ws.current?.close();
    };
  }, []);

  useEffect(() => {
    acting.current = actingAs;
    if (actingAs && ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: "act", personId: actingAs }));
    }
  }, [actingAs]);

  const send = useCallback((cmd: UiCommand) => {
    ws.current?.send(JSON.stringify(cmd));
  }, []);

  /** Sends a command that answers with an id (new person, chat or group). */
  const request = useCallback(
    (make: (requestId: string) => UiCommand) =>
      new Promise<string>((resolve) => {
        const requestId = Math.random().toString(36).slice(2);
        waiters.current.set(requestId, resolve);
        ws.current?.send(JSON.stringify(make(requestId)));
      }),
    [],
  );

  const clearError = useCallback(() => dispatch({ type: "clearError" }), []);
  return { view, send, request, clearError };
}

export async function upload(
  file: Blob,
  opts: { name?: string; voice?: boolean } = {},
): Promise<MediaMeta> {
  const q = new URLSearchParams();
  if (opts.name) q.set("name", opts.name);
  if (opts.voice) q.set("voice", "1");
  const res = await fetch(`/api/media?${q.toString()}`, {
    method: "POST",
    headers: { "content-type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!res.ok) throw new Error(await res.text());
  return ((await res.json()) as { media: MediaMeta }).media;
}
