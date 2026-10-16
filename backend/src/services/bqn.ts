export async function bqnEval(fn: 'mean' | 'sum', values: number[]): Promise<number | null> {
  try {
    const mod = await import('bqn.js' as string).catch(() => null) as unknown as {
      default?: { run?: (src: string) => unknown };
      run?: (src: string) => unknown;
    } | null;
    const run = mod?.default?.run ?? mod?.run;
    if (!run) return null;
    const src = fn === 'sum' ? `+´⟨${values.join(' ')}⟩` : `(+´⟨${values.join(' ')}⟩)÷≠⟨${values.join(' ')}⟩`;
    const out = run(src);
    const n = Number(out);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
