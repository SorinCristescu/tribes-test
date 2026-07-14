import { describe, expect, it } from 'vitest';
import { ExponentialJitterBackoff } from '../src/backoff.js';
import { ConsecutiveFailureBreaker } from '../src/breaker.js';
import { FakeApiClient } from '../src/fake-api-client.js';
import { SlidingWindowLimiter } from '../src/rate-limiter.js';
import { SelfSchedulingSweeper } from '../src/scheduler.js';
import { MemoryTickSink } from '../src/sink.js';
import type { SweepResult } from '../src/types/scheduler.js';
import { FakeClock, FakeRng, stopScheduler } from './support.js';

/** Gaps between consecutive requests == the delays the scheduler actually slept. */
const gaps = (times: readonly number[]): number[] =>
  times.slice(1).map((t, i) => t - (times[i] ?? 0));

describe('backoff: exponential jitter on 429', () => {
  it('grows exponentially, applies jitter, and the sweep completes on recovery', async () => {
    const clock = new FakeClock();
    // Every jitter draw is exactly 0.5, so each delay is exactly half its raw backoff.
    const rng = new FakeRng([0.5]);

    const api = new FakeApiClient({
      clock,
      rng,
      latency: { kind: 'fixed', ms: 0 }, // rng is consumed ONLY by jitter
      script: [{ kind: 'fail', failure: { kind: 'rate-limited', status: 429 }, times: 5 }],
    });
    const sink = new MemoryTickSink();
    const sweeps: SweepResult[] = [];

    const scheduler = new SelfSchedulingSweeper({
      tickers: Array.from({ length: 100 }, (_, i) => `T${i}`), // exactly one batch
      batchSize: 100,
      sweepIntervalMs: 120_000,
      clock,
      api,
      limiter: new SlidingWindowLimiter({ capacity: 900, windowMs: 60_000, clock }),
      // Threshold 6 so five 429s do NOT trip the circuit: this test isolates backoff.
      breaker: new ConsecutiveFailureBreaker({ failureThreshold: 6, openMs: 30_000, clock }),
      backoff: new ExponentialJitterBackoff({
        baseMs: 250,
        factor: 2,
        maxMs: 20_000,
        maxAttempts: 6,
        jitter: 'full',
        rng,
      }),
      sink,
      onSweep: (r) => sweeps.push(r),
    });

    scheduler.start();
    await clock.advance(10_000);

    // Five 429s, then the sixth call succeeds.
    expect(api.calls).toHaveLength(6);
    expect(api.calls.slice(0, 5).every((c) => c.outcome !== 'ok')).toBe(true);
    expect(api.calls[5]?.outcome).toBe('ok');

    // Delays double each attempt: 250/500/1000/2000/4000 raw, halved by jitter=0.5.
    const rawBackoffs = [250, 500, 1000, 2000, 4000];
    const observed = gaps(api.calls.map((c) => c.at));
    expect(observed).toEqual([125, 250, 500, 1000, 2000]);

    // Exponential: each delay is exactly double its predecessor.
    for (let i = 1; i < observed.length; i += 1) {
      expect(observed[i]).toBe((observed[i - 1] ?? 0) * 2);
    }

    // Jitter applied: never the raw backoff, always the rng-scaled one.
    observed.forEach((delay, i) => {
      expect(delay).toBeLessThan(rawBackoffs[i] ?? 0);
      expect(delay).toBe((rawBackoffs[i] ?? 0) * 0.5);
    });

    // The sweep completed after recovery — nothing was dropped.
    expect(sink.ticks).toHaveLength(100);
    expect(sweeps[0]?.batchesFailed).toBe(0);
    expect(sweeps[0]?.ticksWritten).toBe(100);

    await stopScheduler(scheduler, clock);
  });

  it('honors Retry-After as a floor when the server sends one', () => {
    const rng = new FakeRng([0.5]);
    const policy = new ExponentialJitterBackoff({
      baseMs: 250,
      factor: 2,
      maxMs: 20_000,
      maxAttempts: 6,
      jitter: 'full',
      rng,
    });

    // Jitter would say 125ms; the server said 2000ms. The server wins.
    expect(
      policy.nextDelayMs(1, { kind: 'rate-limited', status: 429, retryAfterMs: 2_000 }),
    ).toBe(2_000);

    // A client error is never retried, no matter the attempt.
    expect(policy.nextDelayMs(1, { kind: 'client-error', status: 400 })).toBeNull();

    // Attempts exhausted.
    expect(policy.nextDelayMs(7, { kind: 'network', reason: 'refused' })).toBeNull();
  });
});

describe('circuit breaker: a two-minute outage', () => {
  it('opens, sends nothing while open, fires exactly ONE probe, then resumes', async () => {
    const clock = new FakeClock();
    const rng = new FakeRng([0.5]);

    const api = new FakeApiClient({
      clock,
      rng,
      latency: { kind: 'fixed', ms: 0 },
      // The outage: every call attempted during the first two minutes fails.
      // Six, because the breaker itself suppresses all the rest.
      script: [{ kind: 'fail', failure: { kind: 'network', reason: 'refused' }, times: 6 }],
    });
    const sink = new MemoryTickSink();

    const breaker = new ConsecutiveFailureBreaker({
      failureThreshold: 5,
      openMs: 30_000,
      clock,
    });

    const scheduler = new SelfSchedulingSweeper({
      tickers: Array.from({ length: 1_000 }, (_, i) => `T${i}`), // 10 batches per sweep
      batchSize: 100,
      sweepIntervalMs: 120_000,
      clock,
      api,
      limiter: new SlidingWindowLimiter({ capacity: 900, windowMs: 60_000, clock }),
      breaker,
      // maxAttempts 0: one call per batch, so failures map 1:1 onto batches.
      backoff: new ExponentialJitterBackoff({
        baseMs: 250,
        factor: 2,
        maxMs: 20_000,
        maxAttempts: 0,
        jitter: 'full',
        rng,
      }),
      sink,
    });

    scheduler.start();
    await clock.advance(0); // let sweep 1 run at t=0

    // Sweep 1: batches 1-5 fail and trip the circuit. Batches 6-10 send NOTHING.
    expect(breaker.state()).toBe('open');
    expect(api.calls).toHaveLength(5);
    expect(api.calls.every((c) => c.at === 0)).toBe(true);
    expect(sink.ticks).toHaveLength(0);

    // Sweep 2 at t=120s. The circuit half-opened at t=30s, so ONE probe is allowed.
    // Without the probe-in-flight guard, all 10 queued batches would fire here.
    await clock.advance(120_000);
    const atProbe = api.calls.filter((c) => c.at === 120_000);
    expect(atProbe).toHaveLength(1);
    expect(api.calls).toHaveLength(6);
    // The probe failed, so the circuit re-opened for another 30s.
    expect(breaker.state()).toBe('open');
    expect(sink.ticks).toHaveLength(0);

    // Sweep 3 at t=240s: the outage is over. The probe succeeds and the circuit closes.
    await clock.advance(120_000);
    expect(api.calls.filter((c) => c.at === 240_000)).toHaveLength(10);
    expect(breaker.state()).toBe('closed');

    // Sweeps have resumed: the full 1,000 tickers landed in the sink.
    expect(sink.ticks).toHaveLength(1_000);

    // Zero requests were ever sent while the circuit was open.
    const openWindows = api.calls.filter((c) => c.at > 0 && c.at < 120_000);
    expect(openWindows).toHaveLength(0);

    await stopScheduler(scheduler, clock);
  });
});
