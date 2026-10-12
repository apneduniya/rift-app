import {
  type AuthenticationCreds,
  type AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore,
} from "baileys";

/**
 * Minimal string key-value store the Baileys auth state is persisted through. The gateway backs it
 * with an encrypted Postgres table (ADR-0002 §2); this package has no DB or crypto dependency.
 * Values are opaque JSON strings (BufferJSON-encoded) and must be stored verbatim.
 */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(entries: Readonly<Record<string, string>>): Promise<void>;
  delete(keys: readonly string[]): Promise<void>;
}

/** In-process store for tests and local experiments. Not durable. */
export class InMemoryKeyValueStore implements KeyValueStore {
  readonly data = new Map<string, string>();

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.data.get(key) ?? null);
  }

  set(entries: Readonly<Record<string, string>>): Promise<void> {
    for (const [k, v] of Object.entries(entries)) this.data.set(k, v);
    return Promise.resolve();
  }

  delete(keys: readonly string[]): Promise<void> {
    for (const k of keys) this.data.delete(k);
    return Promise.resolve();
  }
}

export interface StoredAuthState {
  /** Pass to `makeWASocket({ auth })`. Baileys mutates `state.creds` in place. */
  state: AuthenticationState;
  /** Persist `state.creds`; wire to the socket's `creds.update` event. */
  saveCreds(): Promise<void>;
}

const CREDS_KEY = "creds";

/**
 * True once pairing finished (`pair-success` stored the signed device identity). `registered` is
 * not enough: it is set mid-way through pairing-code linking and never for QR linking.
 */
export const isPaired = (creds: AuthenticationCreds): boolean => Boolean(creds.account);
/** `keys/<type>/<id>`: the slash keeps `sender-key` and `sender-key-memory` from colliding. */
const keyFor = (type: string, id: string): string => `keys/${type}/${id}`;

export const serialize = (value: unknown): string => JSON.stringify(value, BufferJSON.replacer);
export const deserialize = (raw: string): unknown => JSON.parse(raw, BufferJSON.reviver);

/**
 * Baileys `AuthenticationState` over a `KeyValueStore`, modelled on Baileys' own
 * `useMultiFileAuthState` (rc14 `lib/Utils/use-multi-file-auth-state.js`). Every signal key type is
 * stored generically, so the v7 `lid-mapping`, `device-list` and `tctoken` keys work unchanged.
 */
export async function createAuthState(store: KeyValueStore): Promise<StoredAuthState> {
  const raw = await store.get(CREDS_KEY);
  // Baileys boundary: creds were written by `saveCreds` from a real AuthenticationCreds object.
  const creds = raw === null ? initAuthCreds() : (deserialize(raw) as AuthenticationCreds);

  const keys: SignalKeyStore = {
    async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
      const out: { [id: string]: SignalDataTypeMap[T] } = {};
      await Promise.all(
        ids.map(async (id) => {
          const value = await store.get(keyFor(type, id));
          if (value === null) return;
          let parsed = deserialize(value);
          if (type === "app-state-sync-key" && parsed !== null && typeof parsed === "object") {
            // Same rehydration as upstream; the proto object keeps its Buffers via BufferJSON.
            parsed = proto.Message.AppStateSyncKeyData.fromObject(parsed);
          }
          // Baileys boundary: the value was stored by `set` below under the same type.
          out[id] = parsed as SignalDataTypeMap[T];
        }),
      );
      return out;
    },
    async set(data: SignalDataSet) {
      const writes: Record<string, string> = {};
      const deletes: string[] = [];
      for (const [type, byId] of Object.entries(data)) {
        if (!byId) continue;
        for (const [id, value] of Object.entries(byId)) {
          const key = keyFor(type, id);
          if (value === null || value === undefined) deletes.push(key);
          else writes[key] = serialize(value);
        }
      }
      if (Object.keys(writes).length > 0) await store.set(writes);
      if (deletes.length > 0) await store.delete(deletes);
    },
  };

  return {
    state: { creds, keys },
    saveCreds: () => store.set({ [CREDS_KEY]: serialize(creds) }),
  };
}
