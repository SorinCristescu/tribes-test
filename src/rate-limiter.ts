import type { AcquireResult, RateLimiter, SlidingWindowConfig } from './types/rate-limiter.js';

/**
 * Sliding-window log: a ring buffer of the timestamps of the last `windowMs` of
 * grants. Not a token bucket — see SlidingWindowConfig for why that breaks.
 */
export class SlidingWindowLimiter implements RateLimiter {
  readonly #capacity: number;
  readonly #windowMs: number;
  readonly #clock: SlidingWindowConfig['clock'];

  /** Grant timestamps, ascending, as a ring of exactly `capacity` slots. */
  readonly #grants: number[];
  #head = 0;
  #size = 0;

  constructor(config: SlidingWindowConfig) {
    if (config.capacity < 1) throw new RangeError('capacity must be >= 1');
    if (config.windowMs < 1) throw new RangeError('windowMs must be >= 1');
    this.#capacity = config.capacity;
    this.#windowMs = config.windowMs;
    this.#clock = config.clock;
    this.#grants = new Array<number>(config.capacity).fill(0);
  }

  acquire(): AcquireResult {
    const now = this.#clock.now();
    const cutoff = now - this.#windowMs;

    // Grants are ascending, so aged-out entries are always at the head.
    while (this.#size > 0) {
      const oldest = this.#grants[this.#head];
      if (oldest === undefined || oldest > cutoff) break;
      this.#head = (this.#head + 1) % this.#capacity;
      this.#size -= 1;
    }

    if (this.#size < this.#capacity) {
      this.#grants[(this.#head + this.#size) % this.#capacity] = now;
      this.#size += 1;
      return { ok: true };
    }

    // Full: the window reopens exactly when the oldest surviving grant ages out.
    const oldest = this.#grants[this.#head] ?? now;
    return { ok: false, retryAfterMs: oldest + this.#windowMs - now };
  }
}
