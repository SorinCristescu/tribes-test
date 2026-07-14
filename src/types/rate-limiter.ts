import type { Clock } from './clock.js';

/**
 * Sync, so it cannot block: it returns a verdict and the *caller* waits.
 * `retryAfterMs` is the exact time until the oldest in-window grant ages out.
 */
export type AcquireResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly retryAfterMs: number };

export interface RateLimiter {
  /** Consumes a slot and returns ok, or refuses and returns the wait. */
  acquire(): AcquireResult;
}

/**
 * Sliding-window LOG — a record of grant timestamps, NOT a token bucket.
 *
 * A token bucket with capacity 900 and a 900/60s refill breaks the guarantee:
 * drain the full bucket at t=0, then spend tokens as they refill, and the window
 * (0, 60) holds 900 + ~900 = 1,800 grants. Double the cap.
 *
 * Required implementation: keep the timestamps of grants from the last `windowMs`.
 * On acquire() at t = clock.now(), evict entries <= t - windowMs. If fewer than
 * `capacity` remain, record t and grant. Otherwise refuse with
 * retryAfterMs = (oldest + windowMs) - t, i.e. exactly when the oldest grant
 * ages out. The cap then holds for EVERY sliding 60s window, not just aligned ones.
 */
export interface SlidingWindowConfig {
  /** Hard cap per window. 900 — headroom under the shared 1,000/min. */
  readonly capacity: number;
  /** Window length. 60_000. */
  readonly windowMs: number;
  /** The only source of time. Never Date.now(). */
  readonly clock: Clock;
}
