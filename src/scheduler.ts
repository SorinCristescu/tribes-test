import type {
  SweepResult,
  SweepScheduler,
  SweepSchedulerConfig,
} from './types/scheduler.js';
import type { Tick, Ticker } from './types/types.js';
import { isApiError } from './errors.js';

function chunk(tickers: readonly Ticker[], size: number): readonly Ticker[][] {
  const out: Ticker[][] = [];
  for (let i = 0; i < tickers.length; i += size) out.push(tickers.slice(i, i + size));
  return out;
}

export class SelfSchedulingSweeper implements SweepScheduler {
  #running = false;
  #loop: Promise<void> | null = null;

  constructor(private readonly config: SweepSchedulerConfig) {
    if (config.batchSize < 1) throw new RangeError('batchSize must be >= 1');
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#loop = this.#run();
  }

  async stop(): Promise<void> {
    this.#running = false;
    await this.#loop;
    this.#loop = null;
  }

  /**
   * Self-scheduling: the next sweep is anchored on this sweep's START, so cadence
   * never drifts. Overlap is structurally impossible — one loop, awaiting itself.
   */
  async #run(): Promise<void> {
    const { clock, sweepIntervalMs, onSweep } = this.config;
    while (this.#running) {
      const startedAt = clock.now();
      const result = await this.#sweep(startedAt);
      onSweep?.(result);
      if (!this.#running) break;
      // An overrun yields a zero sleep: the next sweep starts immediately, late.
      await clock.sleep(Math.max(0, startedAt + sweepIntervalMs - clock.now()));
    }
  }

  async #sweep(startedAt: number): Promise<SweepResult> {
    const { clock, tickers, batchSize, sink, sweepIntervalMs } = this.config;
    const batches = chunk(tickers, batchSize);

    let ticksWritten = 0;
    let batchesFailed = 0;
    for (const batch of batches) {
      if (!this.#running) break;
      const ticks = await this.#fetchBatch(batch);
      if (ticks === null) {
        batchesFailed += 1;
        continue;
      }
      await sink.write(ticks);
      ticksWritten += ticks.length;
    }

    const finishedAt = clock.now();
    return {
      startedAt,
      finishedAt,
      batches: batches.length,
      ticksWritten,
      batchesFailed,
      overran: finishedAt - startedAt > sweepIntervalMs,
    };
  }

  /** null = give up on this batch for this sweep; the next sweep retries it in <=2min. */
  async #fetchBatch(batch: readonly Ticker[]): Promise<readonly Tick[] | null> {
    const { clock, api, limiter, breaker, backoff } = this.config;

    for (let attempt = 1; ; attempt += 1) {
      // Gate 1: the breaker. Open, or someone else holds the half-open probe.
      if (!breaker.tryAcquire().ok) return null;

      // Gate 2: the limiter. Sync verdict; WE do the waiting.
      for (;;) {
        const slot = limiter.acquire();
        if (slot.ok) break;
        await clock.sleep(slot.retryAfterMs);
      }

      try {
        const ticks = await api.getStocks(batch);
        breaker.onSuccess();
        return ticks;
      } catch (err) {
        // A ContractViolation is OUR bug, not a fault: let it escape.
        if (!isApiError(err)) throw err;
        breaker.onFailure();
        const delayMs = backoff.nextDelayMs(attempt, err.failure);
        if (delayMs === null) return null;
        await clock.sleep(delayMs);
      }
    }
  }
}
