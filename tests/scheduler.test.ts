import { describe, expect, it } from 'vitest';
import { ExponentialJitterBackoff } from '../src/backoff.js';
import { ConsecutiveFailureBreaker } from '../src/breaker.js';
import { FakeApiClient } from '../src/fake-api-client.js';
import { SlidingWindowLimiter } from '../src/rate-limiter.js';
import { SelfSchedulingSweeper } from '../src/scheduler.js';
import { MemoryTickSink } from '../src/sink.js';
import type { SweepResult } from '../src/types/scheduler.js';
import { FakeClock, FakeRng, maxRequestsInAnyWindow, stopScheduler } from './support.js';

const TICKERS = Array.from({ length: 30_000 }, (_, i) => `T${i}`);
const WINDOW_MS = 60_000;
const CAP = 900;
const TEN_MINUTES = 600_000;

describe('SelfSchedulingSweeper over 10 minutes of fake time', () => {
  it('sweeps every ticker >=4 times without ever breaching the sliding cap', async () => {
    const clock = new FakeClock();
    const rng = new FakeRng([0.5]);

    const api = new FakeApiClient({
      clock,
      rng,
      latency: { kind: 'fixed', ms: 0 },
      script: [], // healthy: every call succeeds
    });
    const sink = new MemoryTickSink();

    const scheduler = new SelfSchedulingSweeper({
      tickers: TICKERS,
      batchSize: 100,
      sweepIntervalMs: 120_000,
      clock,
      api,
      limiter: new SlidingWindowLimiter({ capacity: CAP, windowMs: WINDOW_MS, clock }),
      breaker: new ConsecutiveFailureBreaker({ failureThreshold: 5, openMs: 30_000, clock }),
      backoff: new ExponentialJitterBackoff({
        baseMs: 250,
        factor: 2,
        maxMs: 20_000,
        maxAttempts: 3,
        jitter: 'full',
        rng,
      }),
      sink,
    });

    scheduler.start();
    await clock.advance(TEN_MINUTES);
    await stopScheduler(scheduler, clock);

    // 1. Every one of the 30,000 tickers was fetched at least four times.
    const fetches = new Map<string, number>();
    for (const call of api.calls) {
      for (const ticker of call.tickers) {
        fetches.set(ticker, (fetches.get(ticker) ?? 0) + 1);
      }
    }
    expect(fetches.size).toBe(30_000);
    const leastFetched = Math.min(...fetches.values());
    expect(leastFetched).toBeGreaterThanOrEqual(4);

    // 2. No sliding 60s window of requests ever exceeded the cap.
    const requestTimes = api.calls.map((c) => c.at);
    expect(maxRequestsInAnyWindow(requestTimes, WINDOW_MS)).toBeLessThanOrEqual(CAP);

    // Every batch is exactly the API's limit, and nothing was dropped.
    expect(api.calls.every((c) => c.tickers.length === 100)).toBe(true);
    expect(api.calls.every((c) => c.outcome === 'ok')).toBe(true);
    expect(sink.ticks.length).toBe(api.calls.length * 100);
  });

  it('does not drift: sweeps start on a fixed 2-minute grid', async () => {
    const clock = new FakeClock();
    const rng = new FakeRng([0.5]);
    const sweeps: SweepResult[] = [];

    const api = new FakeApiClient({
      clock,
      rng,
      // Each sweep now costs 300 x 20ms = 6s of latency. The grid must not shift.
      latency: { kind: 'fixed', ms: 20 },
      script: [],
    });

    const scheduler = new SelfSchedulingSweeper({
      tickers: TICKERS,
      batchSize: 100,
      sweepIntervalMs: 120_000,
      clock,
      api,
      limiter: new SlidingWindowLimiter({ capacity: CAP, windowMs: WINDOW_MS, clock }),
      breaker: new ConsecutiveFailureBreaker({ failureThreshold: 5, openMs: 30_000, clock }),
      backoff: new ExponentialJitterBackoff({
        baseMs: 250,
        factor: 2,
        maxMs: 20_000,
        maxAttempts: 3,
        jitter: 'full',
        rng,
      }),
      sink: new MemoryTickSink(),
      onSweep: (r) => sweeps.push(r),
    });

    scheduler.start();
    // Stop 1ms short of the 10-minute mark: a sweep starts exactly ON 600_000, and
    // stop() would truncate it mid-flight, muddying the duration assertions below.
    await clock.advance(TEN_MINUTES - 1);
    await stopScheduler(scheduler, clock);

    // Anchored on start, not end: 6s of work per sweep does not push the grid.
    expect(sweeps.map((s) => s.startedAt)).toEqual([0, 120_000, 240_000, 360_000, 480_000]);
    expect(sweeps.every((s) => s.finishedAt - s.startedAt === 6_000)).toBe(true);
    expect(sweeps.every((s) => !s.overran)).toBe(true);
    expect(sweeps.every((s) => s.batches === 300 && s.batchesFailed === 0)).toBe(true);
  });
});
