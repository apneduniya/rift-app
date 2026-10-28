import {
  Camera,
  CircleDashed,
  EllipsisVertical,
  MessageCircle,
  MessageSquarePlus,
  Phone,
  Users,
  UsersRound,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { Message, Person } from "../shared/model.js";
import type { Modal } from "./App.js";
import { Avatar } from "./Avatar.js";
import { chatPeer, chatTitle, listTime, preview } from "./format.js";
import type { SimView } from "./sim-client.js";
import { Ticks } from "./Ticks.js";

interface Props {
  view: SimView;
  me: Person;
  selected: string | undefined;
  onSelect: (chatId: string) => void;
  onAct: (personId: string) => void;
  onModal: (m: Modal) => void;
}

export function Sidebar({ view, me, selected, onSelect, onAct, onModal }: Props) {
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState(false);

  const rows = useMemo(() => {
    const last = new Map<string, Message>();
    const unread = new Map<string, number>();
    for (const m of Object.values(view.messages)) {
      const prev = last.get(m.chatId);
      if (!prev || m.at >= prev.at) last.set(m.chatId, m);
      if (m.senderId !== me.id && !m.system && m.status[me.id] && m.status[me.id] !== "read") {
        unread.set(m.chatId, (unread.get(m.chatId) ?? 0) + 1);
      }
    }
    const q = query.trim().toLowerCase();
    return Object.values(view.chats)
      .filter((c) => c.members.includes(me.id) || c.former.includes(me.id))
      .map((c) => ({
        chat: c,
        title: chatTitle(c, me.id, view),
        last: last.get(c.id),
        unread: unread.get(c.id) ?? 0,
      }))
      .filter(
        (r) =>
          !q ||
          r.title.toLowerCase().includes(q) ||
          Object.values(view.messages).some(
            (m) => m.chatId === r.chat.id && m.text.toLowerCase().includes(q),
          ),
      )
      .toSorted((a, b) => (b.last?.at ?? b.chat.createdAt) - (a.last?.at ?? a.chat.createdAt));
  }, [view, me.id, query]);

  const people = Object.values(view.people).filter((p) => !p.isRift);

  return (
    <aside className="sidebar">
      <header className="side-head">
        <Avatar person={me} />
        <label className="acting">
          <span className="muted small">Acting as</span>
          <select value={me.id} onChange={(e) => onAct(e.target.value)} aria-label="Acting as">
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.phone}
              </option>
            ))}
          </select>
        </label>
        <div className="side-actions">
          <button title="People" onClick={() => onModal({ kind: "people" })}>
            <Users size={20} aria-hidden />
          </button>
          <button title="New chat" onClick={() => onModal({ kind: "newChat" })}>
            <MessageSquarePlus size={20} aria-hidden />
          </button>
          <button title="New group" onClick={() => onModal({ kind: "newGroup" })}>
            <UsersRound size={20} aria-hidden />
          </button>
        </div>
      </header>
      {/* The phone app's top bar; the simulator's controls live in its ⋮ menu. */}
      <header className="phone-head">
        <span className="phone-title">WhatsApp</span>
        <button title="Camera (not in the simulator)" disabled>
          <Camera size={22} aria-hidden />
        </button>
        <button title="Menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
          <EllipsisVertical size={22} aria-hidden />
        </button>
        {menu && (
          <div className="phone-menu" role="menu" onMouseLeave={() => setMenu(false)}>
            <span className="menu-label">Acting as (simulator)</span>
            {people.map((p) => (
              <button
                key={p.id}
                role="menuitemradio"
                aria-checked={p.id === me.id}
                className={p.id === me.id ? "picked" : ""}
                onClick={() => (onAct(p.id), setMenu(false))}
              >
                {p.name} · {p.phone}
              </button>
            ))}
            <hr />
            <button role="menuitem" onClick={() => (onModal({ kind: "newGroup" }), setMenu(false))}>
              New group
            </button>
            <button role="menuitem" onClick={() => (onModal({ kind: "people" }), setMenu(false))}>
              People
            </button>
          </div>
        )}
      </header>
      <div className="search">
        <input
          placeholder="Search or start a new chat"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <ul className="chat-list">
        {rows.map(({ chat, title, last, unread }) => {
          const peer = chatPeer(chat, me.id, view);
          const typing = Object.keys(view.typing[chat.id] ?? {}).filter((id) => id !== me.id);
          return (
            <li
              key={chat.id}
              className={chat.id === selected ? "chat-row active" : "chat-row"}
              onClick={() => onSelect(chat.id)}
            >
              {peer ? <Avatar person={peer} /> : <Avatar group={title} />}
              <div className="row-main">
                <div className="row-top">
                  <span className="row-title">{title}</span>
                  <span className={unread ? "row-time unread" : "row-time"}>
                    {last ? listTime(last.at) : ""}
                  </span>
                </div>
                <div className="row-bottom">
                  <span className="row-preview">
                    {typing.length > 0 ? (
                      <i className="typing-text">typing…</i>
                    ) : (
                      <>
                        {last && last.senderId === me.id && !last.system && (
                          <Ticks message={last} />
                        )}
                        {last && chat.kind === "group" && last.senderId !== me.id && !last.system
                          ? `${view.people[last.senderId]?.name ?? ""}: `
                          : ""}
                        {preview(last, me.id, view)}
                      </>
                    )}
                  </span>
                  {unread > 0 && <span className="badge">{unread}</span>}
                </div>
              </div>
            </li>
          );
        })}
        {rows.length === 0 && (
          <li className="muted pad">No chats yet. Start one with the new chat button.</li>
        )}
      </ul>
      <button className="fab" title="New chat" onClick={() => onModal({ kind: "newChat" })}>
        <MessageSquarePlus size={22} aria-hidden />
      </button>
      <nav className="tabs" aria-label="Sections">
        <span className="tab active">
          <MessageCircle size={22} aria-hidden />
          Chats
        </span>
        <span className="tab">
          <CircleDashed size={22} aria-hidden />
          Updates
        </span>
        <span className="tab">
          <Users size={22} aria-hidden />
          Communities
        </span>
        <span className="tab">
          <Phone size={22} aria-hidden />
          Calls
        </span>
      </nav>
    </aside>
  );
}
