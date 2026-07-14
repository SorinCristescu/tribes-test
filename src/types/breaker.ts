import type { Clock } from './clock.js';

export type BreakerState = 'closed' | 'open' | 'half-open';

/**
 * Why a request was refused.
 * - open:            still inside the openMs cooldown.
 * - probe-in-flight: half-open, and the ONE permitted probe is already out.
 *                    This is the reason 300 queued batches don't all probe at
 *                    once the moment the circuit half-opens — only the first
 *                    caller gets `ok`, and the other 299 get this.
 */
export type BreakerRefusal = 'open' | 'probe-in-flight';

export type BreakerPermit =
  | {
      readonly ok: true;
      /** True when this permit IS the single half-open probe. */
      readonly probe: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: BreakerRefusal;
      /** Time until the circuit next half-opens. 0 when a probe is already in flight. */
      readonly retryAfterMs: number;
    };

export interface CircuitBreaker {
  /** State as of clock.now(). Read-only — for assertions and metrics. */
  state(): BreakerState;
  /**
   * Gate before a request. MUTATES.
   *
   * Transitions open -> half-open once openMs has elapsed. In half-open it hands
   * out AT MOST ONE outstanding permit: the first caller gets {ok: true, probe: true},
   * and every subsequent caller is refused with 'probe-in-flight' until that probe
   * reports back via onSuccess()/onFailure(). The invariant is "exactly one probe
   * in flight", not "one probe per turn" — a caller that never settles wedges the
   * circuit, which is the honest failure mode.
   */
  tryAcquire(): BreakerPermit;
  /** Probe succeeded, or a closed-circuit call succeeded: reset to closed, clear the probe. */
  onSuccess(): void;
  /**
   * Counts toward the threshold. A failed half-open probe re-opens for another
   * openMs and clears the in-flight probe.
   */
  onFailure(): void;
}

export interface BreakerConfig {
  /** Consecutive failures that trip the circuit. 5. */
  readonly failureThreshold: number;
  /** How long the circuit stays open before allowing a probe. 30_000. */
  readonly openMs: number;
  /** The only source of time. Never Date.now(). */
  readonly clock: Clock;
}
