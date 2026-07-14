import type { Ticker } from './types.js';
import type { Clock } from './clock.js';
import type { StocksApi } from './fake-api-client.js';
import type { RateLimiter } from './rate-limiter.js';
import type { BackoffPolicy } from './backoff.js';
import type { CircuitBreaker } from './breaker.js';
import type { TickSink } from './sink.js';

export interface SweepResult {
  readonly startedAt: number;
  readonly finishedAt: number;
  /** 300 for 30k tickers at 100/batch. */
  readonly batches: number;
  readonly ticksWritten: number;
  /** Gave up after retries, or the breaker was open. */
  readonly batchesFailed: number;
  /** True when the sweep took longer than sweepIntervalMs — the next one starts late. */
  readonly overran: boolean;
}

export interface SweepSchedulerConfig {
  readonly tickers: readonly Ticker[];
  /** 100 — the API's per-request ceiling. */
  readonly batchSize: number;
  /** 120_000 — every 2 minutes, well inside the 10-minute lag budget. */
  readonly sweepIntervalMs: number;
  readonly clock: Clock;
  readonly api: StocksApi;
  readonly limiter: RateLimiter;
  readonly breaker: CircuitBreaker;
  readonly backoff: BackoffPolicy;
  readonly sink: TickSink;
  /** Only observability surface. Called once per completed sweep. */
  readonly onSweep?: (result: SweepResult) => void;
}

export interface SweepScheduler {
  /** Begins the loop. Idempotent — a second call while running is a no-op. */
  start(): void;
  /** Stops after the in-flight sweep settles. Resolves when the loop has exited. */
  stop(): Promise<void>;
}

/**
 * Per-batch gate order, and the only errors the loop handles:
 *
 *   1. breaker.tryAcquire() — refused with 'open' or 'probe-in-flight' means the
 *      batch waits (or is abandoned for this sweep); it does NOT call the API.
 *   2. limiter.acquire()    — refused means clock.sleep(retryAfterMs), then retry.
 *   3. api.getStocks(batch) — batch.length <= batchSize, always.
 *   4. sink.write(ticks)    — on success. On ApiError, backoff.nextDelayMs()
 *                             decides retry-or-give-up, and the outcome is
 *                             reported to the breaker via onSuccess/onFailure.
 *
 * ONLY ApiError is caught and retried. A ContractViolation from the API client
 * (e.g. a batch larger than 100) is a bug in this scheduler, not a transient
 * fault: it propagates out of start()'s loop and fails the test loudly rather
 * than being absorbed by the backoff policy.
 */
