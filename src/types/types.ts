export type Ticker = string;

/** One price observation. `asOf` is epoch millis from the injected Clock. */
export interface Tick {
  readonly ticker: Ticker;
  readonly price: number;
  readonly asOf: number;
}

/**
 * Why a getStocks call failed.
 * - rate-limited: HTTP 429. Retryable. May carry Retry-After.
 * - server-error: HTTP 5xx. Retryable. May carry Retry-After (e.g. 503).
 * - network:      outage — refused/reset/timeout, no HTTP response. Retryable.
 * - client-error: HTTP 4xx other than 429 (bad ticker, bad auth). NOT retryable.
 */
export type ApiFailure =
  | { readonly kind: 'rate-limited'; readonly status: 429; readonly retryAfterMs?: number }
  | { readonly kind: 'server-error'; readonly status: number; readonly retryAfterMs?: number }
  | { readonly kind: 'network'; readonly reason: 'timeout' | 'refused' | 'reset' }
  | { readonly kind: 'client-error'; readonly status: number };

/** Thrown by StocksApi implementations. The union above is the payload. */
export interface ApiError extends Error {
  readonly failure: ApiFailure;
}

export const MAX_TICKERS_PER_REQUEST = 100;
