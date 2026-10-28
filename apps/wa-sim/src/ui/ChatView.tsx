import { ArrowLeft, EllipsisVertical, Phone, Video } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Chat, Message, Person } from "../shared/model.js";
import type { UiCommand } from "../shared/ui-protocol.js";
import type { Modal } from "./App.js";
import { Avatar } from "./Avatar.js";
import { Bubble } from "./Bubble.js";
import { Composer } from "./Composer.js";
import { chatPeer, chatTitle, dayLabel, presenceText, systemText } from "./format.js";
import type { SimView } from "./sim-client.js";

interface Props {
  view: SimView;
  me: Person;
  chat: Chat;
  send: (cmd: UiCommand) => void;
  onModal: (m: Modal) => void;
  onBack: () => void;
  initialText: string;
}

function jumpTo(id: string): void {
  const el = document.getElementById(`msg-${id}`);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
  el?.classList.add("flash");
  setTimeout(() => el?.classList.remove("flash"), 1200);
}

export function ChatView({ view, me, chat, send, onModal, onBack, initialText }: Props) {
  const [replyTo, setReplyTo] = useState<Message | undefined>();
  const bottom = useRef<HTMLDivElement>(null);
  const messages = useMemo(
    () =>
      Object.values(view.messages)
        .filter((m) => m.chatId === chat.id)
        .toSorted((a, b) => a.at - b.at),
    [view.messages, chat.id],
  );
  const unread = messages.filter(
    (m) => m.senderId !== me.id && m.status[me.id] && m.status[me.id] !== "read",
  ).length;

  // Opening the chat (or receiving while it's open and visible) sends blue ticks.
  useEffect(() => {
    if (unread > 0 && document.visibilityState === "visible")
      send({ type: "read", chatId: chat.id });
  }, [unread, chat.id, send]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") send({ type: "read", chatId: chat.id });
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [chat.id, send]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  const peer = chatPeer(chat, me.id, view);
  const typers = Object.keys(view.typing[chat.id] ?? {}).filter((id) => id !== me.id);
  let subtitle: string;
  if (typers.length > 0) {
    subtitle =
      chat.kind === "group"
        ? `${typers.map((id) => view.people[id]?.name ?? "").join(", ")} typing…`
        : "typing…";
  } else if (peer) {
    subtitle = presenceText(view.presence[peer.id]);
  } else {
    subtitle = chat.members
      .map((id) => (id === me.id ? "You" : (view.people[id]?.name ?? "")))
      .join(", ");
  }
  const member = chat.members.includes(me.id);

  return (
    <section className="chat">
      <header
        className="chat-head"
        onClick={() => chat.kind === "group" && onModal({ kind: "groupInfo", chatId: chat.id })}
      >
        <button
          className="back"
          onClick={(e) => {
            e.stopPropagation();
            onBack();
          }}
          aria-label="Back"
        >
          <ArrowLeft size={22} aria-hidden />
        </button>
        {peer ? <Avatar person={peer} /> : <Avatar group={chat.name} />}
        <div className="head-text">
          <div className="head-title">{chatTitle(chat, me.id, view)}</div>
          <div className={typers.length ? "head-sub typing-text" : "head-sub"}>{subtitle}</div>
        </div>
        {peer && <span className="muted small head-phone">{peer.phone}</span>}
        <span className="head-actions" aria-hidden>
          <Video size={22} />
          <Phone size={20} />
          <EllipsisVertical size={22} />
        </span>
      </header>
      <div className="messages">
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || dayLabel(prev.at) !== dayLabel(m.at);
          return (
            <Fragment key={m.id}>
              {newDay && <div className="day">{dayLabel(m.at)}</div>}
              {m.system ? (
                <div className="system" id={`msg-${m.id}`}>
                  {systemText(m, me.id, view)}
                </div>
              ) : (
                <Bubble
                  view={view}
                  me={me}
                  chat={chat}
                  message={m}
                  continued={Boolean(
                    prev && prev.senderId === m.senderId && !prev.system && !newDay,
                  )}
                  onReply={member ? () => setReplyTo(m) : undefined}
                  onForward={() => onModal({ kind: "forward", messageId: m.id })}
                  onDelete={() => send({ type: "delete", messageId: m.id })}
                  onJump={jumpTo}
                  onReact={
                    member ? (emoji) => send({ type: "react", messageId: m.id, emoji }) : undefined
                  }
                  onEdit={(text) => send({ type: "edit", messageId: m.id, text })}
                />
              )}
            </Fragment>
          );
        })}
        <div ref={bottom} />
      </div>
      {member ? (
        <Composer
          view={view}
          me={me}
          chat={chat}
          send={send}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(undefined)}
          initialText={initialText}
        />
      ) : (
        <div className="not-member">
          You can't send messages to this group because you're no longer a member.
        </div>
      )}
    </section>
  );
}
