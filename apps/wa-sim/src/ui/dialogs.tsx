import { type ReactNode, useState } from "react";
import type { Chat, Person } from "../shared/model.js";
import type { UiCommand } from "../shared/ui-protocol.js";
import { Avatar } from "./Avatar.js";
import { chatTitle, time } from "./format.js";
import type { SimView } from "./sim-client.js";

type Request = (make: (requestId: string) => UiCommand) => Promise<string>;

function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

function PersonRow({ person, children }: { person: Person; children?: ReactNode }) {
  return (
    <li className="person-row">
      <Avatar person={person} size={32} />
      <span className="grow">
        {person.name} <span className="muted small">{person.phone}</span>
      </span>
      {children}
    </li>
  );
}

interface Base {
  view: SimView;
  me: Person;
  onClose: () => void;
}

export function NewChatDialog({
  view,
  me,
  request,
  onOpen,
  onClose,
}: Base & { request: Request; onOpen: (id: string) => void }) {
  const others = Object.values(view.people).filter((p) => p.id !== me.id);
  const open = async (withId: string) => {
    onOpen(await request((requestId) => ({ type: "chat.direct", requestId, withId })));
    onClose();
  };
  return (
    <Dialog title="New chat" onClose={onClose}>
      <ul className="pick">
        {others.map((p) => (
          <PersonRow key={p.id} person={p}>
            <button onClick={() => void open(p.id)}>Chat</button>
          </PersonRow>
        ))}
      </ul>
    </Dialog>
  );
}

export function NewGroupDialog({
  view,
  me,
  request,
  onOpen,
  onClose,
}: Base & { request: Request; onOpen: (id: string) => void }) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const create = async () => {
    onOpen(
      await request((requestId) => ({ type: "group.create", requestId, name, memberIds: picked })),
    );
    onClose();
  };
  return (
    <Dialog title="New group" onClose={onClose}>
      <input
        placeholder="Group name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoFocus
      />
      <ul className="pick">
        {Object.values(view.people)
          .filter((p) => p.id !== me.id)
          .map((p) => (
            <PersonRow key={p.id} person={p}>
              <input
                type="checkbox"
                checked={picked.includes(p.id)}
                onChange={() => toggle(p.id)}
              />
            </PersonRow>
          ))}
      </ul>
      <button className="primary" disabled={!name.trim()} onClick={() => void create()}>
        Create group
      </button>
    </Dialog>
  );
}

export function PeopleDialog({
  view,
  me,
  send,
  request,
  onAct,
  onClose,
}: Base & { send: (c: UiCommand) => void; request: Request; onAct: (id: string) => void }) {
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | undefined>();
  const add = async () => {
    if (!name.trim()) return;
    await request((requestId) => ({ type: "person.create", requestId, name }));
    setName("");
  };
  return (
    <Dialog title="People" onClose={onClose}>
      <p className="muted small">
        Everyone here is fictional, on the unassigned +999 country code. Open a person in a new tab
        to be several people at once. Rift is played by the bot connection.
      </p>
      <ul className="pick">
        {Object.values(view.people).map((p) => (
          <PersonRow key={p.id} person={p}>
            {editing?.id === p.id ? (
              <>
                <input
                  value={editing.name}
                  onChange={(e) => setEditing({ id: p.id, name: e.target.value })}
                />
                <button
                  onClick={() => {
                    send({ type: "person.rename", id: p.id, name: editing.name });
                    setEditing(undefined);
                  }}
                >
                  Save
                </button>
              </>
            ) : p.isRift ? (
              <span className="muted small">
                {view.presence[p.id]?.online ? "bot online" : "bot"}
              </span>
            ) : (
              <>
                <button onClick={() => setEditing({ id: p.id, name: p.name })}>Rename</button>
                <a href={`/?as=${encodeURIComponent(p.id)}`} target="_blank" rel="noreferrer">
                  New tab
                </a>
                <button disabled={p.id === me.id} onClick={() => (onAct(p.id), onClose())}>
                  Be {p.name.split(" ")[0]}
                </button>
              </>
            )}
          </PersonRow>
        ))}
      </ul>
      <div className="inline">
        <input
          placeholder="New person's name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="primary" onClick={() => void add()}>
          Add
        </button>
      </div>
    </Dialog>
  );
}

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

export function ForwardDialog({
  view,
  me,
  messageId,
  send,
  onClose,
}: Base & { messageId: string; send: (c: UiCommand) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const chats = Object.values(view.chats).filter((c) => c.members.includes(me.id));
  return (
    <Dialog title="Forward message to" onClose={onClose}>
      <ul className="pick">
        {chats.map((c) => (
          <li key={c.id} className="person-row">
            <span className="grow">{chatTitle(c, me.id, view)}</span>
            <input
              type="checkbox"
              checked={picked.includes(c.id)}
              onChange={() =>
                setPicked((p) => (p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id]))
              }
            />
          </li>
        ))}
      </ul>
      <button
        className="primary"
        disabled={picked.length === 0}
        onClick={() => {
          send({ type: "forward", messageId, chatIds: picked });
          onClose();
        }}
      >
        Forward
      </button>
    </Dialog>
  );
}
