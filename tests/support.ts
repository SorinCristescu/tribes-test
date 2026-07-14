import type { Clock } from '../src/types/clock.js';
import type { Rng } from '../src/types/rng.js';
import type { SweepScheduler } from '../src/types/scheduler.js';

/**
 * Drain the microtask queue. setImmediate is a macrotask, so every pending
 * promise chain runs to completion before it fires — no real time passes.
 */
const flush = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

/** Deterministic clock. Time only moves when a test says so. */
export class FakeClock implements Clock {
  #now: number;
  #waiters: Array<{ at: number; resolve: () => void }> = [];

  constructor(startMs = 0) {
    this.#now = startMs;
  }

  now(): number {
    return this.#now;
  }

  sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.#waiters.push({ at: this.#now + ms, resolve });
    });
  }

  /**
   * Move time forward, waking sleepers in deadline order. Flushes between wakes,
   * so code that sleeps again after waking (the sweep loop) schedules its next
   * sleep before we decide what to wake next.
   */
  async advance(ms: number): Promise<void> {
    const target = this.#now + ms;
    await flush();
    for (;;) {
      const due = this.#waiters.filter((w) => w.at <= target);
      if (due.length === 0) break;
      const nextAt = Math.min(...due.map((w) => w.at));
      this.#now = nextAt;
      const ready = this.#waiters.filter((w) => w.at <= nextAt);
      this.#waiters = this.#waiters.filter((w) => w.at > nextAt);
      for (const w of ready) w.resolve();
      await flush();
    }
    this.#now = target;
    await flush();
  }
}

/** Cycles a fixed sequence, so every jitter draw is pinned. */
export class FakeRng implements Rng {
  #i = 0;

  constructor(private readonly values: readonly number[]) {}

  next(): number {
    const v = this.values[this.#i % this.values.length];
    this.#i += 1;
    return v ?? 0;
  }
}

/**
 * The largest number of timestamps falling in ANY half-open window of `windowMs`.
 * Only windows that START on a request can be maximal, so checking those is enough.
 */
export function maxRequestsInAnyWindow(times: readonly number[], windowMs: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  let max = 0;
  let lo = 0;
  for (let hi = 0; hi < sorted.length; hi += 1) {
    const right = sorted[hi] ?? 0;
    while ((sorted[lo] ?? 0) <= right - windowMs) lo += 1;
    max = Math.max(max, hi - lo + 1);
  }
  return max;
}

/**
 * stop() waits out the in-flight clock.sleep, so a parked loop needs the clock
 * pushed forward to unblock it. (This is the AbortSignal we deliberately skipped.)
 */
export async function stopScheduler(scheduler: SweepScheduler, clock: FakeClock): Promise<void> {
  const stopping = scheduler.stop();
  await clock.advance(300_000);
  await stopping;
}
