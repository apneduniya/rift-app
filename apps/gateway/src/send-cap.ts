/**
 * Daily send limits for one Rift number (ban hygiene, ADR-0002 §3). These are Rift's own
 * conservative choices for a single number in a closed beta, not WhatsApp figures: WhatsApp
 * publishes no limits for linked-device clients. Revisit with real volume (RIFT-47).
 */
export const DAILY_SEND_CAP = {
  /**
   * Above this many sends in a UTC day, proactive messages (routines, reminders: outbox rows with
   * `proactive`) are not sent; they are finished `failed` with `daily_cap`. Replies to someone who
   * just wrote in still go.
   */
  soft: 500,
  /** Above this, nothing is sent at all, replies included, until 00:00 UTC. */
  hard: 1_000,
  /** Log a warning once the day's sends reach this share of the soft cap. */
  warnAt: 0.8,
};

export type DailySendLimits = typeof DAILY_SEND_CAP;

/** Thrown instead of sending when the day's cap is reached; the outbox records `daily_cap`. */
export class DailyCapReached extends Error {
  override readonly name = "DailyCapReached";
  constructor(readonly ceiling: "soft" | "hard") {
    super(`daily send ${ceiling} cap reached`);
  }
}

/**
 * Counts sends per UTC day, in memory (a restart starts the count again, which errs towards
 * sending; the pacer still limits the rate). Logs once per day per threshold, counts only.
 */
export class DailySendCap {
  private day = "";
  private count = 0;
  private readonly logged = new Set<string>();

  constructor(
    private readonly log: (line: string) => void = () => undefined,
    private readonly limits: DailySendLimits = DAILY_SEND_CAP,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get sentToday(): number {
    this.roll();
    return this.count;
  }

  /** Throws `DailyCapReached` if this send must not go out today. */
  check(proactive: boolean): void {
    this.roll();
    if (this.count >= this.limits.hard) {
      this.once(
        "hard",
        `whatsapp: HARD daily send ceiling reached (${this.limits.hard} sends today); every send, ` +
          "replies included, is blocked until 00:00 UTC",
      );
      throw new DailyCapReached("hard");
    }
    if (proactive && this.count >= this.limits.soft) {
      this.once(
        "soft",
        `whatsapp: daily soft cap reached (${this.limits.soft} sends today); proactive messages ` +
          "are blocked until 00:00 UTC, replies still go",
      );
      throw new DailyCapReached("soft");
    }
  }

  /** A send went out. */
  record(): void {
    this.roll();
    this.count += 1;
    if (this.count >= Math.ceil(this.limits.soft * this.limits.warnAt)) {
      this.once(
        "warn",
        `whatsapp: ${this.count} sends today, ${Math.round(this.limits.warnAt * 100)}% of the daily ` +
          `soft cap (${this.limits.soft})`,
      );
    }
  }

  private once(key: string, line: string): void {
    if (this.logged.has(key)) return;
    this.logged.add(key);
    this.log(line);
  }

  private roll(): void {
    const day = this.now().toISOString().slice(0, 10);
    if (day === this.day) return;
    this.day = day;
    this.count = 0;
    this.logged.clear();
  }
}
