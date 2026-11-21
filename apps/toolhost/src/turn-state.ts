import type { BrowseTurn } from "@rift/tools";

/**
 * State that spans several tool calls. Per turn: receipts waiting for `send_to_user`. Per chat:
 * the links Otie's web searches returned (OT-009), kept while the chat is active, since the next
 * turn ("open the second one") resumes the same tainted session. The toolhost is one process in
 * v1 (ADR-0012), so memory is enough; turn entries expire with the token.
 */
export class TurnState {
  private readonly turns = new Map<
    string,
    { receipts: string[]; browsing: BrowseTurn; expiresAt: number }
  >();
  private readonly chats = new Map<string, { searchedUrls: Set<string>; expiresAt: number }>();

  constructor(
    private readonly ttlMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
    /** How long a chat's search links last after its last use: the tainted session's idle gap. */
    private readonly chatIdleMs = 30 * 60_000,
  ) {}

  receipts(turnId: string): string[] {
    return this.turn(turnId).receipts;
  }

  /**
   * Browser auto mode's counts for this turn (ADR-0036): reviewer flags and click runs. A new
   * message from the person is a new turn, so it starts them again.
   */
  browsing(turnId: string): BrowseTurn {
    return this.turn(turnId).browsing;
  }

  private turn(turnId: string) {
    this.sweep();
    let entry = this.turns.get(turnId);
    if (!entry) {
      const browsing = { flags: 0, clicks: { other: [], task: [] } };
      entry = { receipts: [], browsing, expiresAt: this.now() + this.ttlMs };
      this.turns.set(turnId, entry);
    }
    return entry;
  }

  /** Links this chat's recent web searches returned; each use keeps them another idle gap. */
  searchedUrls(conversationId: string): Set<string> {
    this.sweep();
    let entry = this.chats.get(conversationId);
    if (!entry) {
      entry = { searchedUrls: new Set(), expiresAt: 0 };
      this.chats.set(conversationId, entry);
    }
    entry.expiresAt = this.now() + this.chatIdleMs;
    return entry.searchedUrls;
  }

  private sweep(): void {
    const t = this.now();
    for (const [id, e] of this.turns) if (e.expiresAt <= t) this.turns.delete(id);
    for (const [id, e] of this.chats) if (e.expiresAt <= t) this.chats.delete(id);
  }
}
