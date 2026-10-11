import { useState } from "react";
import type { Chat } from "../shared/model.js";
import type { UiCommand } from "../shared/ui-protocol.js";
import { type Base, Dialog, PersonRow } from "./dialogs.js";
import { time } from "./format.js";

export function GroupInfoDialog({
  view,
  me,
  chat,
  send,
  onClose,
}: Base & { chat: Chat; send: (c: UiCommand) => void }) {
  const [name, setName] = useState(chat.name);
  const [adding, setAdding] = useState("");
  const admin = chat.admins.includes(me.id);
  const outside = Object.values(view.people).filter((p) => !chat.members.includes(p.id));
  return (
    <Dialog title="Group info" onClose={onClose}>
      <div className="inline">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={!chat.members.includes(me.id)}
        />
        <button
          disabled={name.trim() === chat.name}
          onClick={() => send({ type: "group.rename", chatId: chat.id, name })}
        >
          Rename
        </button>
      </div>
      <h3>{chat.members.length} members</h3>
      <ul className="pick">
        {chat.members.map((id) => {
          const p = view.people[id];
          if (!p) return null;
          const joined = chat.joined[id];
          const by = joined?.addedBy ? (view.people[joined.addedBy]?.name ?? "") : "";
          return (
            <PersonRow key={id} person={p}>
              <span className="muted small">
                {chat.admins.includes(id) ? "Admin · " : ""}
                {by ? `added by ${by}` : "creator"} · {joined ? time(joined.joinedAt) : ""}
              </span>
              {admin && id !== me.id && (
                <button
                  onClick={() => send({ type: "group.remove", chatId: chat.id, personId: id })}
                >
                  Remove
                </button>
              )}
            </PersonRow>
          );
        })}
      </ul>
      {admin && outside.length > 0 && (
        <div className="inline">
          <select value={adding} onChange={(e) => setAdding(e.target.value)}>
            <option value="">Add member…</option>
            {outside.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            disabled={!adding}
            onClick={() => {
              send({ type: "group.add", chatId: chat.id, personIds: [adding] });
              setAdding("");
            }}
          >
            Add
          </button>
        </div>
      )}
      {chat.members.includes(me.id) && (
        <button
          className="danger"
          onClick={() => {
            send({ type: "group.leave", chatId: chat.id });
            onClose();
          }}
        >
          Exit group
        </button>
      )}
    </Dialog>
  );
}
