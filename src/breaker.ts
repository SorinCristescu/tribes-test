import type {
  BreakerConfig,
  BreakerPermit,
  BreakerState,
  CircuitBreaker,
} from './types/breaker.js';

export class ConsecutiveFailureBreaker implements CircuitBreaker {
  #failures = 0;
  /** When the circuit opened, or null while closed. */
  #openedAt: number | null = null;
  /** True while the single half-open probe is out and unsettled. */
  #probeInFlight = false;

  constructor(private readonly config: BreakerConfig) {}

  state(): BreakerState {
    if (this.#openedAt === null) return 'closed';
    const elapsed = this.config.clock.now() - this.#openedAt;
    return elapsed >= this.config.openMs ? 'half-open' : 'open';
  }

  tryAcquire(): BreakerPermit {
    const openedAt = this.#openedAt;
    if (openedAt === null) return { ok: true, probe: false };

    const now = this.config.clock.now();
    const reopensAt = openedAt + this.config.openMs;
    if (now < reopensAt) {
      return { ok: false, reason: 'open', retryAfterMs: reopensAt - now };
    }

    // Half-open: exactly one probe may be outstanding. The first caller through
    // takes it; the other 299 queued batches are turned away right here.
    if (this.#probeInFlight) {
      return { ok: false, reason: 'probe-in-flight', retryAfterMs: 0 };
    }
    this.#probeInFlight = true;
    return { ok: true, probe: true };
  }

  onSuccess(): void {
    this.#failures = 0;
    this.#openedAt = null;
    this.#probeInFlight = false;
  }

  onFailure(): void {
    const wasOpen = this.#openedAt !== null;
    this.#probeInFlight = false;
    this.#failures += 1;

    // A failed half-open probe re-opens for another full openMs.
    if (wasOpen || this.#failures >= this.config.failureThreshold) {
      this.#openedAt = this.config.clock.now();
    }
  }
}
