import { BatteryFull, Signal, Wifi } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { ChatView } from "./ChatView.js";
import { ForwardDialog, NewChatDialog, NewGroupDialog, PeopleDialog } from "./dialogs.js";
import { GroupInfoDialog } from "./GroupInfoDialog.js";
import { useSim } from "./sim-client.js";
import { Sidebar } from "./Sidebar.js";

export type Modal =
  | { kind: "newChat" }
  | { kind: "newGroup" }
  | { kind: "people" }
  | { kind: "groupInfo"; chatId: string }
  | { kind: "forward"; messageId: string };

const params = new URLSearchParams(location.search);
const STORAGE_KEY = "wa-sim-acting-as";
/** `?view=phone`: the phone app's look inside a phone frame (demos and recordings). */
const PHONE = params.get("view") === "phone";
document.documentElement.dataset["view"] = PHONE ? "phone" : "web";

function StatusBar() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="status-bar" aria-hidden>
      <span>{now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
      <span className="status-icons">
        <Signal size={14} />
        <Wifi size={14} />
        <BatteryFull size={18} />
      </span>
    </div>
  );
}

/** In phone view, the app inside a phone frame with a status bar; otherwise the app as it is. */
function Frame({ children }: { children: ReactNode }) {
  if (!PHONE) return <>{children}</>;
  return (
    <div className="stage">
      <div className="device">
        <StatusBar />
        {children}
      </div>
      <p className="caption">WhatsApp simulator · fictional +999 numbers · not the real app</p>
    </div>
  );
}

export function App() {
  // Each tab remembers its own person (sessionStorage), so several tabs can be different people.
  const [actingAs, setActingAs] = useState<string | undefined>(
    () => sessionStorage.getItem(STORAGE_KEY) ?? undefined,
  );
  const { view, send, request, clearError } = useSim(actingAs);
  const [selected, setSelected] = useState<string | undefined>();
  const [modal, setModal] = useState<Modal | undefined>();
  const [draft, setDraft] = useState<{ chatId: string; text: string } | undefined>();

  const act = (id: string) => {
    sessionStorage.setItem(STORAGE_KEY, id);
    setActingAs(id);
    setSelected(undefined);
  };

  // ?as=<name or id> picks the person, creating a new fake person with that name if there is
  // none (so the portal's dev sign-up can hand over a brand-new person); otherwise the first one.
  useEffect(() => {
    if (!view.ready) return;
    const people = Object.values(view.people).filter((p) => !p.isRift);
    const asParam = params.get("as")?.trim();
    const wanted = asParam?.toLowerCase();
    const fromUrl = wanted
      ? people.find((p) => p.id === wanted || p.name.toLowerCase() === wanted)
      : undefined;
    if (fromUrl && fromUrl.id !== actingAs) act(fromUrl.id);
    else if (asParam && !fromUrl) {
      void request((requestId) => ({ type: "person.create", requestId, name: asParam })).then(act);
    } else if (!actingAs || !view.people[actingAs]) {
      const first = people[0];
      if (first) act(first.id);
    }
  }, [view.ready]);

  // wa.me-style deep link: ?phone=99900000000&text=Hi%20Otie!%20My%20code%20is%20ABCD-EFGH
  useEffect(() => {
    const phone = params.get("phone");
    if (!view.ready || !actingAs || !phone) return;
    const target = Object.values(view.people).find(
      (p) => p.phone.replace("+", "") === phone.replace(/\D/g, ""),
    );
    if (!target || target.id === actingAs) return;
    void request((requestId) => ({ type: "chat.direct", requestId, withId: target.id })).then(
      (chatId) => {
        setSelected(chatId);
        setDraft({ chatId, text: params.get("text") ?? "" });
      },
    );
    params.delete("phone");
  }, [view.ready, actingAs]);

  const me = actingAs ? view.people[actingAs] : undefined;
  const chat = selected ? view.chats[selected] : undefined;
  const visible = useMemo(
    () =>
      chat && me && (chat.members.includes(me.id) || chat.former.includes(me.id))
        ? chat
        : undefined,
    [chat, me],
  );

  const infoChat = modal?.kind === "groupInfo" ? view.chats[modal.chatId] : undefined;

  useEffect(() => {
    document.title = me ? `${me.name} · WhatsApp simulator` : "WhatsApp simulator";
  }, [me]);

  if (!view.ready || !me) {
    return (
      <Frame>
        <div className="loading">{view.online ? "Loading…" : "Connecting to the simulator…"}</div>
      </Frame>
    );
  }

  return (
    <Frame>
      <div className="app">
        <Sidebar
          view={view}
          me={me}
          selected={visible?.id}
          onSelect={setSelected}
          onAct={act}
          onModal={setModal}
        />
        {visible ? (
          <ChatView
            key={visible.id}
            view={view}
            me={me}
            chat={visible}
            send={send}
            onModal={setModal}
            onBack={() => setSelected(undefined)}
            initialText={draft?.chatId === visible.id ? draft.text : ""}
          />
        ) : (
          <div className="empty-pane">
            <h1>WhatsApp simulator</h1>
            <p>
              You are <b>{me.name}</b> ({me.phone}). Pick a chat, or open another tab to be someone
              else at the same time.
            </p>
            <p className="muted">
              Fictional people on the unassigned +999 country code. Local dev only.
            </p>
          </div>
        )}
        {!view.online && (
          <div className="banner">Disconnected from the simulator. Reconnecting…</div>
        )}
        {view.error && (
          <div className="toast" onClick={clearError} role="alert">
            {view.error}
          </div>
        )}
        {modal?.kind === "newChat" && (
          <NewChatDialog
            view={view}
            me={me}
            request={request}
            onOpen={setSelected}
            onClose={() => setModal(undefined)}
          />
        )}
        {modal?.kind === "newGroup" && (
          <NewGroupDialog
            view={view}
            me={me}
            request={request}
            onOpen={setSelected}
            onClose={() => setModal(undefined)}
          />
        )}
        {modal?.kind === "people" && (
          <PeopleDialog
            view={view}
            me={me}
            send={send}
            request={request}
            onAct={act}
            onClose={() => setModal(undefined)}
          />
        )}
        {infoChat && (
          <GroupInfoDialog
            view={view}
            me={me}
            chat={infoChat}
            send={send}
            onClose={() => setModal(undefined)}
          />
        )}
        {modal?.kind === "forward" && (
          <ForwardDialog
            view={view}
            me={me}
            messageId={modal.messageId}
            send={send}
            onClose={() => setModal(undefined)}
          />
        )}
      </div>
    </Frame>
  );
}
