import type { CSSProperties, ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface StatStripItem {
  label: string
  value: ReactNode
  hint?: ReactNode
}

export interface StatStripProps {
  items: StatStripItem[]
  className?: string
}

/** KPI row: 2×2 grid with hairline separation on mobile, N vertical-hairline columns on sm+. */
export function StatStrip({ items, className }: StatStripProps) {
  if (items.length === 0) return null
  const style = { "--stat-strip-cols": items.length } as CSSProperties
  return (
    <div
      style={style}
      className={cn(
        "grid grid-cols-2 sm:[grid-template-columns:repeat(var(--stat-strip-cols),minmax(0,1fr))]",
        className
      )}
    >
      {items.map((item, index) => {
        const isTrailingOddMobile =
          items.length % 2 === 1 && index === items.length - 1
        return (
        <div
          key={item.label}
          className={cn(
            "min-w-0 py-0.5 pr-3 sm:pr-4",
            isTrailingOddMobile && "col-span-2 sm:col-span-1",
            index % 2 === 1 && !isTrailingOddMobile && "border-l border-border pl-3",
            index >= 2 && "border-t border-border pt-3 sm:border-t-0 sm:pt-0.5",
            index > 0 && "sm:border-l sm:pl-4",
            "sm:first:pl-0 sm:last:pr-0",
          )}
        >
          <span className="block text-xs text-muted-foreground">{item.label}</span>
          <div className="mt-0.5 text-xl font-medium tabular-nums tracking-tight lg:text-2xl">
            {item.value}
          </div>
          {item.hint && <p className="mt-0.5 text-xs text-muted-foreground">{item.hint}</p>}
        </div>
        )
      })}
    </div>
  )
}
