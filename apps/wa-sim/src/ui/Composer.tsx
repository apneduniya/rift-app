import { Mic, Paperclip, SendHorizontal, Smile, Square, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { Chat, Message, Person } from "../shared/model.js";
import type { UiCommand } from "../shared/ui-protocol.js";
import { type SimView, upload } from "./sim-client.js";

interface Props {
  view: SimView;
  me: Person;
  chat: Chat;
  send: (cmd: UiCommand) => void;
  replyTo: Message | undefined;
  onCancelReply: () => void;
  initialText: string;
}

const EMOJI = [
  "😀",
  "😂",
  "😊",
  "😍",
  "🙏",
  "👍",
  "👎",
  "🎉",
  "❤️",
  "😢",
  "😮",
  "🔥",
  "✅",
  "🚗",
  "🏊",
  "♟️",
  "🗑️",
  "📅",
];

export function Composer({ view, me, chat, send, replyTo, onCancelReply, initialText }: Props) {
  const [text, setText] = useState(initialText);
  const [mentionIds, setMentionIds] = useState<string[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | undefined>();
  const [emoji, setEmoji] = useState(false);
  const [recording, setRecording] = useState<MediaRecorder | undefined>();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const typingAt = useRef(0);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => input.current?.focus(), [replyTo]);

  const candidates =
    chat.kind === "group" && mentionQuery !== undefined
      ? chat.members
          .filter((id) => id !== me.id)
          .map((id) => view.people[id])
          .filter((p): p is Person => Boolean(p && p.name.toLowerCase().startsWith(mentionQuery)))
      : [];

  const typing = () => {
    const now = Date.now();
    if (now - typingAt.current > 3000) {
      typingAt.current = now;
      send({ type: "typing", chatId: chat.id, state: "composing" });
    }
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(() => {
      typingAt.current = 0;
      send({ type: "typing", chatId: chat.id, state: "paused" });
    }, 4000);
  };

  const onChange = (value: string) => {
    setText(value);
    typing();
    const caret = input.current?.selectionStart ?? value.length;
    const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
    setMentionQuery(match ? (match[1] ?? "").toLowerCase() : undefined);
  };

  const pickMention = (p: Person) => {
    const caret = input.current?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([^\s@]*)$/, `@${p.name} `);
    setText(before + text.slice(caret));
    setMentionIds((ids) => [...new Set([...ids, p.id])]);
    setMentionQuery(undefined);
    input.current?.focus();
  };

  const submit = (mediaIds: string[] = []) => {
    if (!text.trim() && mediaIds.length === 0) return;
    const cmd: UiCommand = {
      type: "send",
      chatId: chat.id,
      text: text.trim(),
      mediaIds,
      mentionIds,
    };
    if (replyTo) cmd.quotedId = replyTo.id;
    send(cmd);
    setText("");
    setMentionIds([]);
    setMentionQuery(undefined);
    onCancelReply();
    typingAt.current = 0;
    if (idle.current) clearTimeout(idle.current);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const first = candidates[0];
      if (first) pickMention(first);
      else submit();
    } else if (e.key === "Escape") {
      setMentionQuery(undefined);
      onCancelReply();
    }
  };

  const attach = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      const ids: string[] = [];
      for (const f of Array.from(files)) ids.push((await upload(f, { name: f.name })).id);
      submit(ids); // the typed text becomes the caption
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      recording.stop();
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const rec = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = () => {
      for (const t of stream.getTracks()) t.stop();
      setRecording(undefined);
      const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
      void upload(blob, { voice: true }).then((meta) => {
        const cmd: UiCommand = { type: "send", chatId: chat.id, text: "", mediaIds: [meta.id] };
        if (replyTo) cmd.quotedId = replyTo.id;
        send(cmd);
        onCancelReply();
      });
    };
    rec.start();
    setRecording(rec);
    send({ type: "typing", chatId: chat.id, state: "composing" });
  };

  return (
    <footer className="composer">
      {replyTo && (
        <div className="reply-bar">
          <div className="quote">
            <div className="quote-name">
              {replyTo.senderId === me.id ? "You" : (view.people[replyTo.senderId]?.name ?? "")}
            </div>
            <div className="quote-text">{replyTo.text || `📎 ${replyTo.media[0]?.kind ?? ""}`}</div>
          </div>
          <button onClick={onCancelReply} aria-label="Cancel reply">
            <X size={18} aria-hidden />
          </button>
        </div>
      )}
      {candidates.length > 0 && (
        <ul className="mentions">
          {candidates.map((p) => (
            <li key={p.id} onMouseDown={(e) => (e.preventDefault(), pickMention(p))}>
              <b>{p.name}</b> <span className="muted small">{p.phone}</span>
            </li>
          ))}
        </ul>
      )}
      {emoji && (
        <div className="emoji">
          {EMOJI.map((e) => (
            <button key={e} onClick={() => setText((t) => t + e)}>
              {e}
            </button>
          ))}
        </div>
      )}
      <div className="compose-row">
        <div className="pill">
          <button onClick={() => setEmoji((v) => !v)} title="Emoji">
            <Smile size={22} aria-hidden />
          </button>
          <textarea
            ref={input}
            rows={1}
            value={text}
            placeholder={recording ? "Recording… tap ■ to send" : "Message"}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKey}
          />
          <button onClick={() => file.current?.click()} title="Attach" disabled={busy}>
            <Paperclip size={21} aria-hidden />
          </button>
          <input
            ref={file}
            type="file"
            hidden
            multiple
            onChange={(e) => void attach(e.target.files)}
          />
        </div>
        {text.trim() ? (
          <button className="send" onClick={() => submit()} title="Send">
            <SendHorizontal size={21} aria-hidden />
          </button>
        ) : (
          <button
            className={recording ? "send recording" : "send"}
            onClick={() => void toggleRecording()}
            title={recording ? "Stop and send" : "Record voice message"}
          >
            {recording ? (
              <Square size={18} fill="currentColor" aria-hidden />
            ) : (
              <Mic size={21} aria-hidden />
            )}
          </button>
        )}
      </div>
    </footer>
  );
}
