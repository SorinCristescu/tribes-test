import type { TickSink } from './types/sink.js';
import type { Tick } from './types/types.js';

/** Trivial in-memory sink. Keeps every tick written, in order. */
export class MemoryTickSink implements TickSink {
  readonly #ticks: Tick[] = [];

  get ticks(): readonly Tick[] {
    return this.#ticks;
  }

  async write(ticks: readonly Tick[]): Promise<void> {
    this.#ticks.push(...ticks);
  }
}
