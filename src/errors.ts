import type { ApiError, ApiFailure } from './types/types.js';
import type { ContractViolation } from './types/fake-api-client.js';

/** A transient, possibly-retryable fault from the API. The scheduler handles these. */
export class StocksApiError extends Error implements ApiError {
  constructor(readonly failure: ApiFailure) {
    super(`getStocks failed: ${failure.kind}`);
    this.name = 'StocksApiError';
  }
}

/**
 * The caller broke the API contract. NOT retryable, NOT an ApiError — the
 * scheduler lets these escape so a batching bug fails loudly.
 */
export class ContractViolationError extends Error implements ContractViolation {
  constructor(
    readonly violation: ContractViolation['violation'],
    readonly received: number,
    readonly limit: number,
  ) {
    super(`API contract violated (${violation}): received ${received}, limit ${limit}`);
    this.name = 'ContractViolationError';
  }
}

export function isApiError(err: unknown): err is StocksApiError {
  return err instanceof StocksApiError;
}
