export interface Clock {
  /** Epoch millis. The single source of "now" for all logic under test. */
  now(): number;
  /** Resolves after `ms` of *clock* time. A fake clock resolves these on advance(). */
  sleep(ms: number): Promise<void>;
}
