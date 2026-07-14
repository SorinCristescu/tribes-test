import type {
  FakeApiConfig,
  FakeStocksApi,
  LatencyModel,
  RecordedCall,
  ScriptedResponse,
} from './types/fake-api-client.js';
import type { Tick, Ticker } from './types/types.js';
import { MAX_TICKERS_PER_REQUEST } from './types/types.js';
import { ContractViolationError, StocksApiError } from './errors.js';

/** Expand `times` so each queue entry is exactly one call. */
function expand(script: readonly ScriptedResponse[]): ScriptedResponse[] {
  return script.flatMap((step) => Array<ScriptedResponse>(step.times ?? 1).fill(step));
}

export class FakeApiClient implements FakeStocksApi {
  readonly #config: FakeApiConfig;
  readonly #queue: ScriptedResponse[];
  readonly #recorded: RecordedCall[] = [];
  #next = 0;

  constructor(config: FakeApiConfig) {
    this.#config = config;
    this.#queue = expand(config.script);
  }

  get calls(): readonly RecordedCall[] {
    return this.#recorded;
  }

  async getStocks(tickers: readonly Ticker[]): Promise<readonly Tick[]> {
    // Contract checks run BEFORE latency is spent and BEFORE the script advances,
    // so a bad batch never consumes a scripted failure or lands in `calls`.
    this.#enforceContract(tickers);

    const at = this.#config.clock.now();
    await this.#config.clock.sleep(this.#latencyMs());
    const asOf = this.#config.clock.now();

    const step = this.#queue[this.#next++];
    if (step?.kind === 'fail') {
      this.#recorded.push({ tickers, at, outcome: step.failure });
      throw new StocksApiError(step.failure);
    }

    const priceFor = this.#config.priceFor ?? (() => 100);
    this.#recorded.push({ tickers, at, outcome: 'ok' });
    return tickers.map((ticker) => ({ ticker, price: priceFor(ticker, asOf), asOf }));
  }

  /** The real API's limits, enforced so a scheduler batching bug fails loudly. */
  #enforceContract(tickers: readonly Ticker[]): void {
    if (tickers.length === 0) {
      throw new ContractViolationError('empty-batch', 0, MAX_TICKERS_PER_REQUEST);
    }
    if (tickers.length > MAX_TICKERS_PER_REQUEST) {
      throw new ContractViolationError(
        'batch-too-large',
        tickers.length,
        MAX_TICKERS_PER_REQUEST,
      );
    }
    if (new Set(tickers).size !== tickers.length) {
      throw new ContractViolationError(
        'duplicate-ticker',
        tickers.length,
        new Set(tickers).size,
      );
    }
  }

  #latencyMs(): number {
    const latency: LatencyModel = this.#config.latency;
    if (latency.kind === 'fixed') return latency.ms;
    const spread = latency.maxMs - latency.minMs;
    return Math.round(latency.minMs + this.#config.rng.next() * spread);
  }
}
