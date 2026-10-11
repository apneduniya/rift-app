/**
 * Keeps only the last `maxChars` characters written to it (ADR-0016 §2a: bounded stderr).
 * rocky-proxy appended CLI stderr to an unbounded string for the life of the process.
 */
export class TextRingBuffer {
  private chunks: string[] = [];
  private size = 0;
  private dropped = false;

  constructor(private readonly maxChars = 8_192) {}

  write(chunk: string): void {
    if (!chunk) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > this.maxChars && this.chunks.length > 0) {
      const head = this.chunks[0] ?? "";
      const excess = this.size - this.maxChars;
      if (head.length <= excess) {
        this.chunks.shift();
        this.size -= head.length;
      } else {
        this.chunks[0] = head.slice(excess);
        this.size -= excess;
      }
      this.dropped = true;
    }
  }

  /** The retained tail, prefixed with an ellipsis when older text was dropped. */
  text(): string {
    const body = this.chunks.join("");
    return this.dropped ? `…${body}` : body;
  }

  get length(): number {
    return this.size;
  }
}
