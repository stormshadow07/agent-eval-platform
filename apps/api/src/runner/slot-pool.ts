/**
 * Concurrency slots. Each running trial holds one slot for as long as it runs, and each slot is its own unix user
 * (uidBase + slot) in Docker, so concurrently running trials cannot read each other's home, workspace or process environment.
 * Without per-slot users (host mode) the pool still bounds total concurrency.
 */
export class SlotPool {
  private readonly busy = new Set<number>();
  constructor(readonly size: number) {}

  acquire(): number | null {
    for (let i = 0; i < this.size; i++) {
      if (!this.busy.has(i)) {
        this.busy.add(i);
        return i;
      }
    }
    return null;
  }
  release(slot: number): void {
    this.busy.delete(slot);
  }
  get free(): number {
    return this.size - this.busy.size;
  }
}
