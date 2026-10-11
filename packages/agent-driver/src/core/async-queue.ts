/*
 * Derived from rocky-proxy `core/src/async-queue.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: formatting only.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */

/**
 * A single-consumer async queue that is also an `AsyncIterable`. Producers `push`; the consumer
 * iterates with `for await`. Unbounded buffering is fine at agent output rates.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<(r: IteratorResult<T>) => void> = [];
  private closed = false;
  private failure: unknown;

  get isClosed(): boolean {
    return this.closed;
  }

  push(value: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value, done: false });
    } else {
      this.values.push(value);
    }
  }

  /** Close the queue. Pending and future iterations end after buffered values drain. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wakeAll();
  }

  /** Close the queue with an error that rejects the consumer's iteration. */
  fail(error: unknown): void {
    if (this.closed) return;
    this.failure = error;
    this.closed = true;
    this.wakeAll();
  }

  private wakeAll(): void {
    let waiter = this.waiters.shift();
    while (waiter) {
      waiter({ value: undefined, done: true });
      waiter = this.waiters.shift();
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      if (this.values.length > 0) {
        yield this.values.shift() as T;
        continue;
      }
      if (this.failure !== undefined) throw this.failure;
      if (this.closed) return;
      const result = await new Promise<IteratorResult<T>>((resolve) => {
        this.waiters.push(resolve);
      });
      if (this.failure !== undefined) throw this.failure;
      if (result.done) return;
      yield result.value;
    }
  }
}
