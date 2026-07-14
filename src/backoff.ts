import type { BackoffPolicy, ExponentialJitterConfig } from './types/backoff.js';
import type { ApiFailure } from './types/types.js';

/** Retry-After, when the failure carries one. */
function retryAfterFloorMs(failure: ApiFailure): number {
  return 'retryAfterMs' in failure ? (failure.retryAfterMs ?? 0) : 0;
}

export class ExponentialJitterBackoff implements BackoffPolicy {
  constructor(private readonly config: ExponentialJitterConfig) {}

  nextDelayMs(attempt: number, failure: ApiFailure): number | null {
    if (failure.kind === 'client-error') return null;
    if (attempt > this.config.maxAttempts) return null;

    const { baseMs, factor, maxMs, jitter, rng } = this.config;
    const backoff = Math.min(maxMs, baseMs * factor ** (attempt - 1));

    // Drawn unconditionally so the Rng sequence advances once per call, whether
    // or not Retry-After ends up dominating. Predictable draws == assertable tests.
    const r = rng.next();
    const jittered = jitter === 'full' ? r * backoff : backoff / 2 + r * (backoff / 2);

    // Retry-After is a floor: never sooner than the server said, jitter may push later.
    return Math.round(Math.max(retryAfterFloorMs(failure), jittered));
  }
}
