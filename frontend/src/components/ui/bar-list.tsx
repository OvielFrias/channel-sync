import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface BarListItem {
  key: string
  label: ReactNode
  /** Drives the bar length relative to the largest value in the list. */
  value: number
  /** Right-aligned display value; defaults to `value`. */
  display?: ReactNode
  /** Small muted text under the label (e.g. a share or a secondary metric). */
  hint?: ReactNode
}

export interface BarListProps {
  items: BarListItem[]
  className?: string
}

/** Ranked breakdown: label + mono value on one line, a thin hairline-weight bar beneath. */
export function BarList({ items, className }: BarListProps) {
  const max = Math.max(...items.map((item) => item.value), 0)
  return (
    <ul className={cn("space-y-3", className)}>
      {items.map((item) => (
        <li key={item.key} className="min-w-0">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{item.label}</span>
            <span className="shrink-0 font-mono tabular-nums">{item.display ?? item.value}</span>
          </div>
          <div className="mt-1.5 h-1 rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-foreground/70"
              style={{ width: `${max > 0 ? (item.value / max) * 100 : 0}%` }}
            />
          </div>
          {item.hint && <p className="mt-1 text-xs text-muted-foreground">{item.hint}</p>}
        </li>
      ))}
    </ul>
  )
}
