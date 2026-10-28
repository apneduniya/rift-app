import { Ban, FileText, Forward, Mic, Pencil, Reply, SmilePlus, Trash2 } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import {
  type Chat,
  type MediaMeta,
  type Message,
  type Person,
  QUICK_REACTIONS,
} from "../shared/model.js";
import { time } from "./format.js";
import { RichText } from "./RichText.js";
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
  /** Set or ("") remove my reaction; absent when I can't react (not a member). */
  onReact: ((emoji: string) => void) | undefined;
  onEdit: (text: string) => void;
}

/** Reactions under a bubble: each emoji once with a count; tapping removes mine. */
function Reactions({
  message: m,
  me,
  view,
  onReact,
}: {
  message: Message;
  me: Person;
  view: SimView;
  onReact: ((emoji: string) => void) | undefined;
}) {
  const entries = Object.entries(m.reactions ?? {});
  if (entries.length === 0) return null;
  const emojis = [...new Set(entries.map(([, e]) => e))];
  const who = entries
    .map(([id, e]) => `${id === me.id ? "You" : (view.people[id]?.name ?? "")} ${e}`)
    .join(", ");
  const mine = m.reactions?.[me.id];
  return (
    <button
      className="reactions"
      title={mine ? `${who} (tap to remove yours)` : who}
      onClick={() => mine && onReact?.("")}
    >
      {emojis.join("")}
      {entries.length > 1 && <span className="reaction-count">{entries.length}</span>}
    </button>
  );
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
          {media.voice && <Mic size={18} aria-label="Voice message" />}
          <audio src={src} controls preload="metadata" />
        </div>
      );
    case "document":
      return (
        <a className="media-doc" href={src} download={media.fileName ?? true}>
          <FileText size={18} aria-hidden /> {media.fileName ?? "Document"}{" "}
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
  onReact,
  onEdit,
}: Props) {
  const mine = m.senderId === me.id;
  const sender = view.people[m.senderId];
  const quoted = m.quotedId ? view.messages[m.quotedId] : undefined;
  const touch = useRef<number | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<string | undefined>();
  const myReaction = m.reactions?.[me.id];
  const editable = mine && !m.forwarded && Boolean(m.text);
  const saveEdit = () => {
    if (draft?.trim() && draft !== m.text) onEdit(draft);
    setDraft(undefined);
  };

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
      // Long-press (or right-click) opens the reaction picker, like the phone app.
      onContextMenu={(e) => {
        if (!onReact || m.deleted) return;
        e.preventDefault();
        setPicking(true);
      }}
    >
      <div className={`bubble ${m.reactions ? "has-reactions" : ""}`}>
        {m.riftFirstContact && (
          <div className="violation">
            ⚠ Otie messaged first: reply-first violation (ADR-0002 §3)
          </div>
        )}
        {chat.kind === "group" && !mine && !continued && (
          <div className="sender" style={{ color: sender?.color }}>
            {sender?.name ?? "Unknown"} <span className="muted small">{sender?.phone}</span>
          </div>
        )}
        {m.forwarded && (
          <div className="forwarded">
            <Forward size={13} aria-hidden /> Forwarded
          </div>
        )}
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
          <div className="deleted">
            <Ban size={14} aria-hidden /> This message was deleted
          </div>
        ) : (
          <>
            {m.media.map((x) => (
              <Media key={x.id} media={x} />
            ))}
            {draft !== undefined ? (
              <div className="edit-box">
                <textarea
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      saveEdit();
                    } else if (e.key === "Escape") setDraft(undefined);
                  }}
                />
                <div className="edit-actions">
                  <button onClick={() => setDraft(undefined)}>Cancel</button>
                  <button className="primary" onClick={saveEdit}>
                    Save
                  </button>
                </div>
              </div>
            ) : (
              m.text && (
                <div className={`text ${m.editedAt ? "edited" : ""}`}>
                  <RichText text={m.text} leaf={(t) => withMentions(t, m, view)} />
                </div>
              )
            )}
          </>
        )}
        <div className="meta">
          {m.editedAt && !m.deleted && <span className="edited-label">Edited</span>}
          {time(m.at)}
          {mine && <Ticks message={m} />}
        </div>
        {picking && onReact && (
          <div className="reaction-picker" onMouseLeave={() => setPicking(false)}>
            {QUICK_REACTIONS.map((e) => (
              <button
                key={e}
                className={myReaction === e ? "picked" : ""}
                onClick={() => {
                  onReact(myReaction === e ? "" : e);
                  setPicking(false);
                }}
              >
                {e}
              </button>
            ))}
          </div>
        )}
        {!m.deleted && <Reactions message={m} me={me} view={view} onReact={onReact} />}
        {!m.deleted && (
          <div className="menu">
            {onReact && (
              <button onClick={() => setPicking((x) => !x)} title="React">
                <SmilePlus size={16} aria-hidden />
              </button>
            )}
            {onReply && (
              <button onClick={onReply} title="Reply">
                <Reply size={16} aria-hidden />
              </button>
            )}
            <button onClick={onForward} title="Forward">
              <Forward size={16} aria-hidden />
            </button>
            {editable && (
              <button onClick={() => setDraft(m.text)} title="Edit">
                <Pencil size={16} aria-hidden />
              </button>
            )}
            {mine && (
              <button onClick={onDelete} title="Delete for everyone">
                <Trash2 size={16} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
