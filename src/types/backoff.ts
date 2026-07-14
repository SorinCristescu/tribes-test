import type { ApiFailure } from './types.js';
import type { Rng } from './rng.js';

export interface BackoffPolicy {
  /**
   * Delay before retry #`attempt` (1-based), or `null` to stop retrying —
   * either the failure is not retryable (client-error) or attempts are exhausted.
   * A `retryAfterMs` on the failure acts as a floor: we never retry sooner than
   * the server told us to, but jitter may push us later.
   *
   * Sync and deterministic given the injected Rng. Implementations MUST draw
   * jitter from `config.rng.next()` — never Math.random() — or recovery tests
   * cannot assert an exact delay.
   */
  nextDelayMs(attempt: number, failure: ApiFailure): number | null;
}

export interface ExponentialJitterConfig {
  readonly baseMs: number;
  readonly factor: number;
  /** Ceiling on the backoff before jitter is applied. */
  readonly maxMs: number;
  readonly maxAttempts: number;
  /** full: uniform in [0, backoff). equal: backoff/2 + uniform in [0, backoff/2). */
  readonly jitter: 'full' | 'equal';
  /** The only source of randomness. Never Math.random(). */
  readonly rng: Rng;
}
