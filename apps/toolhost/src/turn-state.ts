/**
 * Per-turn state that spans several tool calls (receipts waiting for `send_to_user`). The
 * toolhost is one process in v1 (ADR-0012), so memory is enough; entries expire with the token.
 */
export class TurnState {
  private readonly turns = new Map<string, { receipts: string[]; expiresAt: number }>();

  constructor(
    private readonly ttlMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  receipts(turnId: string): string[] {
    this.sweep();
    let entry = this.turns.get(turnId);
    if (!entry) {
      entry = { receipts: [], expiresAt: this.now() + this.ttlMs };
      this.turns.set(turnId, entry);
    }
    return entry.receipts;
  }

  private sweep(): void {
    const t = this.now();
    for (const [id, e] of this.turns) if (e.expiresAt <= t) this.turns.delete(id);
  }
}
