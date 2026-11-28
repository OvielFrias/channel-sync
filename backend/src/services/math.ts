import { bqnEval } from './bqn.js';

// Every input is stored with its result, and a Markov matrix grows with the square of its states,
// so the Math Lab takes bounded input.
export const MAX_MATH_VALUES = 10_000;
export const MAX_MARKOV_STATES = 100;
export const MAX_MARKOV_STATE_LENGTH = 100;
export const MAX_DATASET_NAME_LENGTH = 200;
export const MAX_DATASET_JSON_BYTES = 256 * 1024;

/** Why the input is refused, or null when it is within the Math Lab limits. */
export function mathInputProblem(input: { values?: unknown[]; sequence?: string[] }): string | null {
  const values = input.values ?? input.sequence ?? [];
  if (values.length > MAX_MATH_VALUES) return `At most ${MAX_MATH_VALUES} values per run`;
  if (input.sequence) {
    if (input.sequence.some(state => state.length > MAX_MARKOV_STATE_LENGTH)) return `States can be at most ${MAX_MARKOV_STATE_LENGTH} characters`;
    if (new Set(input.sequence).size > MAX_MARKOV_STATES) return `At most ${MAX_MARKOV_STATES} distinct states per run`;
  }
  return null;
}

export interface RegressionResult {
  slope: number;
  intercept: number;
  r2: number;
  n: number;
}

export interface StatsResult {
  n: number;
  mean: number;
  median: number;
  variance: number;
  stddev: number;
  min: number;
  max: number;
}

export interface MarkovResult {
  states: string[];
  matrix: number[][];
  nextFromLast: Record<string, number>;
}

export async function linearRegression(x: number[], y: number[]): Promise<RegressionResult> {
  const n = x.length;
  const meanX = x.reduce((a, b) => a + b, 0) / n;
  const meanY = y.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (x[i] - meanX) * (y[i] - meanY);
    den += (x[i] - meanX) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = meanY - slope * meanX;
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    ssTot += (y[i] - meanY) ** 2;
    ssRes += (y[i] - (slope * x[i] + intercept)) ** 2;
  }
  const r2 = ssTot === 0 ? 0 : 1 - ssRes / ssTot;
  return { slope, intercept, r2, n };
}

export async function descriptiveStats(values: number[]): Promise<StatsResult> {
  const sorted = [...values].sort((a, b) => a - b);
  const n = values.length;
  const bqnMean = await bqnEval('mean', values);
  const mean = bqnMean ?? values.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return {
    n,
    mean,
    median,
    variance,
    stddev: Math.sqrt(variance),
    min: sorted[0],
    max: sorted[n - 1],
  };
}

export function markovChain(sequence: string[]): MarkovResult {
  const states = [...new Set(sequence)];
  const idx = new Map(states.map((s, i) => [s, i]));
  const counts: number[][] = states.map(() => states.map(() => 0));
  for (let i = 0; i < sequence.length - 1; i++) {
    counts[idx.get(sequence[i])!][idx.get(sequence[i + 1])!] += 1;
  }
  const matrix = counts.map((row) => {
    const total = row.reduce((a, b) => a + b, 0);
    return row.map((c) => (total === 0 ? 0 : c / total));
  });
  const last = sequence[sequence.length - 1];
  const nextFromLast: Record<string, number> = {};
  if (last !== undefined && idx.has(last)) {
    const row = matrix[idx.get(last)!];
    states.forEach((s, i) => {
      nextFromLast[s] = row[i];
    });
  }
  return { states, matrix, nextFromLast };
}
