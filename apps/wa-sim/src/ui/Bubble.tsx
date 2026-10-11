import { type ReactNode, useRef } from "react";
import type { Chat, MediaMeta, Message, Person } from "../shared/model.js";
import { time } from "./format.js";
import type { SimView } from "./sim-client.js";
import { Ticks } from "./Ticks.js";

interface Props {
  view: SimView;
  me: Person;
  chat: Chat;
  message: Message;
  continued: boolean;
  onReply: (() => void) | undefined;
  onForward: () => void;
  onDelete: () => void;
  onJump: (id: string) => void;
}

/** Highlights "@Name" for people the message mentions. */
function withMentions(text: string, message: Message, view: SimView): ReactNode {
  const names = message.mentions
    .map((id) => view.people[id]?.name)
    .filter((n): n is string => Boolean(n))
    .toSorted((a, b) => b.length - a.length);
  if (names.length === 0) return text;
  const re = new RegExp(
    `(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))`,
    "gi",
  );
  return text.split(re).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="mention">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function Media({ media }: { media: MediaMeta }) {
  const src = `/media/${media.id}`;
  switch (media.kind) {
    case "image":
      return <img className="media-img" src={src} alt={media.fileName ?? "image"} />;
    case "sticker":
      return <img className="media-sticker" src={src} alt="sticker" />;
    case "video":
      return <video className="media-img" src={src} controls />;
    case "audio":
      return (
        <div className="media-audio">
          {media.voice && <span title="Voice message">🎤</span>}
          <audio src={src} controls preload="metadata" />
        </div>
      );
    case "document":
      return (
        <a className="media-doc" href={src} download={media.fileName ?? true}>
          📄 {media.fileName ?? "Document"}{" "}
          <span className="muted small">{Math.ceil(media.size / 1024)} kB</span>
        </a>
      );
  }
}

export function Bubble({
  view,
  me,
  chat,
  message: m,
  continued,
  onReply,
  onForward,
  onDelete,
  onJump,
}: Props) {
  const mine = m.senderId === me.id;
  const sender = view.people[m.senderId];
  const quoted = m.quotedId ? view.messages[m.quotedId] : undefined;
  const touch = useRef<number | undefined>(undefined);

  return (
    <div
      id={`msg-${m.id}`}
      className={`row ${mine ? "mine" : "theirs"} ${continued ? "continued" : ""}`}
      onDoubleClick={onReply}
      // Swipe right to reply, like the phone app.
      onTouchStart={(e) => (touch.current = e.touches[0]?.clientX)}
      onTouchEnd={(e) => {
        const start = touch.current;
        const end = e.changedTouches[0]?.clientX;
        if (start !== undefined && end !== undefined && end - start > 60) onReply?.();
      }}
    >
      <div className="bubble">
        {m.riftFirstContact && (
          <div className="violation">
            ⚠ Rift messaged first: reply-first violation (ADR-0002 §3)
          </div>
        )}
        {chat.kind === "group" && !mine && !continued && (
          <div className="sender" style={{ color: sender?.color }}>
            {sender?.name ?? "Unknown"} <span className="muted small">{sender?.phone}</span>
          </div>
        )}
        {m.forwarded && <div className="forwarded">↪ Forwarded</div>}
        {quoted && (
          <div className="quote" onClick={() => onJump(quoted.id)}>
            <div className="quote-name">
              {quoted.senderId === me.id ? "You" : (view.people[quoted.senderId]?.name ?? "")}
            </div>
            <div className="quote-text">
              {quoted.deleted
                ? "This message was deleted"
                : quoted.text || (quoted.media[0] ? `📎 ${quoted.media[0].kind}` : "")}
            </div>
          </div>
        )}
        {m.deleted ? (
          <div className="deleted">🚫 This message was deleted</div>
        ) : (
          <>
            {m.media.map((x) => (
              <Media key={x.id} media={x} />
            ))}
            {m.text && <div className="text">{withMentions(m.text, m, view)}</div>}
          </>
        )}
        <div className="meta">
          {time(m.at)}
          {mine && <Ticks message={m} />}
        </div>
        {!m.deleted && (
          <div className="menu">
            {onReply && (
              <button onClick={onReply} title="Reply">
                ↩
              </button>
            )}
            <button onClick={onForward} title="Forward">
              ↪
            </button>
            {mine && (
              <button onClick={onDelete} title="Delete for everyone">
                🗑
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
