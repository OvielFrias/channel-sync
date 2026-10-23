import { cn } from '@/lib/utils';

/** Percentage change from `prev` to `curr`; null when there is no usable baseline. */
export function calcDelta(curr: number | null | undefined, prev: number | null | undefined): number | null {
  if (curr == null || prev == null || prev === 0) return null;
  return ((curr - prev) / prev) * 100;
}

/** Change pill: `normal` when a rise is good, `inverse` when a rise is bad (CPA), `neutral` when it is neither. */
export function Delta({
  delta,
  type = 'normal',
}: {
  delta: number | null;
  type?: 'normal' | 'inverse' | 'neutral';
}) {
  if (delta == null || !Number.isFinite(delta)) return null;
  const isUp = delta > 0;
  const isDown = delta < 0;
  if (!isUp && !isDown) {
    return <span className="text-[11px] font-medium tabular-nums text-muted-foreground">0%</span>;
  }

  let color = 'text-muted-foreground';
  if (type === 'normal') {
    color = isUp ? 'bg-success/10 text-success' : 'bg-destructive/10 text-destructive';
  } else if (type === 'inverse') {
    color = isUp ? 'bg-destructive/10 text-destructive' : 'bg-success/10 text-success';
  }

  return (
    <span className={cn('inline-flex w-fit items-center gap-0.5 rounded-sm px-1 py-px text-[11px] font-medium tabular-nums', color)}>
      <span>{isUp ? '↑' : '↓'}</span>
      <span>{Math.abs(delta).toFixed(1)}%</span>
    </span>
  );
}
