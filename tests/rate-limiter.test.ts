import { describe, expect, it } from 'vitest';
import { SlidingWindowLimiter } from '../src/rate-limiter.js';
import { FakeClock, maxRequestsInAnyWindow } from './support.js';

const CAPACITY = 900;
const WINDOW_MS = 60_000;

describe('SlidingWindowLimiter', () => {
  it('never grants more than 900 in ANY sliding 60s window, over 2000 acquires', async () => {
    const clock = new FakeClock();
    const limiter = new SlidingWindowLimiter({
      capacity: CAPACITY,
      windowMs: WINDOW_MS,
      clock,
    });

    // Hammer it: take a slot the moment one is free, exactly as the scheduler does.
    const grants: number[] = [];
    while (grants.length < 2000) {
      const result = limiter.acquire();
      if (result.ok) {
        grants.push(clock.now());
      } else {
        await clock.advance(result.retryAfterMs);
      }
    }

    expect(grants).toHaveLength(2000);
    // It actually had to throttle us — otherwise this test proves nothing.
    expect(clock.now()).toBeGreaterThan(0);
    expect(maxRequestsInAnyWindow(grants, WINDOW_MS)).toBeLessThanOrEqual(CAPACITY);
  });

  it('refuses exactly until the oldest grant ages out', async () => {
    const clock = new FakeClock();
    const limiter = new SlidingWindowLimiter({
      capacity: CAPACITY,
      windowMs: WINDOW_MS,
      clock,
    });

    for (let i = 0; i < CAPACITY; i += 1) expect(limiter.acquire().ok).toBe(true);

    // Full. The window reopens exactly 60s after the oldest grant, not a ms sooner.
    expect(limiter.acquire()).toEqual({ ok: false, retryAfterMs: 60_000 });

    await clock.advance(59_999);
    expect(limiter.acquire()).toEqual({ ok: false, retryAfterMs: 1 });

    await clock.advance(1);
    expect(limiter.acquire().ok).toBe(true);
  });

  it('a token bucket would pass 900-at-once; the log still holds the window', async () => {
    const clock = new FakeClock();
    const limiter = new SlidingWindowLimiter({
      capacity: CAPACITY,
      windowMs: WINDOW_MS,
      clock,
    });

    // Burst the full capacity at t=0 — the classic token-bucket exploit.
    const grants: number[] = [];
    for (let i = 0; i < CAPACITY; i += 1) {
      expect(limiter.acquire().ok).toBe(true);
      grants.push(0);
    }

    // A bucket refilling at 900/60s would hand out ~900 more before t=60_000,
    // putting 1800 in one window. The log hands out zero.
    await clock.advance(59_999);
    expect(limiter.acquire().ok).toBe(false);
    expect(maxRequestsInAnyWindow(grants, WINDOW_MS)).toBe(CAPACITY);
  });
});
