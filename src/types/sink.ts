import type { Tick } from './types.js';

export interface TickSink {
  /** Durably record a batch. Rejects if the batch could not be persisted. */
  write(ticks: readonly Tick[]): Promise<void>;
}
