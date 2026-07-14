import type { ApiFailure, Tick, Ticker } from './types.js';
import type { Clock } from './clock.js';
import type { Rng } from './rng.js';

export interface StocksApi {
  /**
   * Fetch quotes for at most MAX_TICKERS_PER_REQUEST (100) tickers.
   *
   * Over-sized batches are a CALLER BUG, not an API failure: implementations
   * throw ContractViolation (see below), never an ApiError. Rejecting with an
   * ApiFailure would be wrong — the scheduler would route it through the backoff
   * policy, count it as a failed batch, and a batching bug would degrade into a
   * quiet retry storm instead of a loud test failure.
   */
  getStocks(tickers: readonly Ticker[]): Promise<readonly Tick[]>;
}

/**
 * The fake broke its own contract, or the caller broke the API's.
 *
 * Deliberately NOT an ApiError and NOT carrying an ApiFailure, so it is outside
 * everything the scheduler knows how to retry: it propagates straight out of the
 * sweep loop and fails the test. The fake enforces the real API's 100-ticker
 * ceiling precisely so a chunking bug in the scheduler cannot pass silently.
 */
export interface ContractViolation extends Error {
  readonly violation: 'batch-too-large' | 'empty-batch' | 'duplicate-ticker';
  /** What the caller actually sent, for the assertion message. */
  readonly received: number;
  readonly limit: number;
}

/** Consumed in order, one entry per call. `times` repeats an entry. */
export type ScriptedResponse =
  | { readonly kind: 'ok'; readonly times?: number }
  | { readonly kind: 'fail'; readonly failure: ApiFailure; readonly times?: number };

export type LatencyModel =
  | { readonly kind: 'fixed'; readonly ms: number }
  | { readonly kind: 'uniform'; readonly minMs: number; readonly maxMs: number };

export interface FakeApiConfig {
  readonly clock: Clock;
  /** Only consumed by the 'uniform' latency model. Never Math.random(). */
  readonly rng: Rng;
  readonly latency: LatencyModel;
  /** Failure sequence. Once exhausted, every subsequent call succeeds. */
  readonly script: readonly ScriptedResponse[];
  /** Price for a ticker at a given time. Deterministic; defaults to a constant. */
  readonly priceFor?: (ticker: Ticker, asOf: number) => number;
}

export interface RecordedCall {
  readonly tickers: readonly Ticker[];
  readonly at: number;
  readonly outcome: 'ok' | ApiFailure;
}

export interface FakeStocksApi extends StocksApi {
  /**
   * Every call, in order — for asserting batch sizes and request spacing.
   * Contract violations are thrown BEFORE latency is spent and BEFORE the script
   * is advanced, so a rejected over-sized batch never appears here and never
   * consumes a scripted failure.
   */
  readonly calls: readonly RecordedCall[];
}
