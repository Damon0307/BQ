/**
 * Minimal promise-chained FIFO task queue. Guarantees that tasks run strictly one after another
 * in enqueue order even when earlier tasks take longer to resolve, so a slow older write can never
 * land after a newer write and overwrite it.
 */
export class SerialTaskQueue {
  private tail: Promise<void> = Promise.resolve();
  private activeAndQueued = 0;

  get pendingCount(): number {
    return this.activeAndQueued;
  }

  onIdle(): Promise<void> {
    return this.tail;
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    this.activeAndQueued += 1;
    const run = async (): Promise<T> => {
      try {
        return await task();
      } finally {
        this.activeAndQueued = Math.max(0, this.activeAndQueued - 1);
      }
    };
    const next: Promise<T> = this.tail.then(run, run);
    this.tail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}
