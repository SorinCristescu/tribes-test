export interface Rng {
  /** Uniform in [0, 1), same contract as Math.random. */
  next(): number;
}
