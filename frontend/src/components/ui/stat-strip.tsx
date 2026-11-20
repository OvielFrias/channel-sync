import type { CSSProperties, ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface StatStripItem {
  label: string
  value: ReactNode
  hint?: ReactNode
  highlighted?: boolean
}

export interface StatStripProps {
  items: StatStripItem[]
  className?: string
  /** Wrap onto more rows on sm+ instead of fitting every item into one row; columns are split by spacing, not hairlines. */
  wrap?: boolean
}

/** KPI band on the canvas tint: 2×2 grid with hairline separation on mobile, N vertical-hairline columns on sm+. Values are set slightly condensed. */
export function StatStrip({ items, className, wrap = false }: StatStripProps) {
  if (items.length === 0) return null
  const style = { "--stat-strip-cols": items.length } as CSSProperties
  return (
    <div
      style={style}
      className={cn(
        "grid grid-cols-2 rounded-xl bg-canvas px-4 py-3.5 sm:px-5 sm:py-4",
        wrap
          ? "sm:[grid-template-columns:repeat(auto-fill,minmax(6rem,1fr))] sm:gap-x-4 sm:gap-y-3"
          : "sm:[grid-template-columns:repeat(var(--stat-strip-cols),minmax(0,1fr))]",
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
            index % 2 === 1 && !isTrailingOddMobile && "border-l border-border pl-4",
            index >= 2 && "border-t border-border pt-3 sm:border-t-0 sm:pt-0.5",
            wrap ? "sm:border-l-0 sm:pl-0 sm:pr-0" : [index > 0 && "sm:border-l sm:pl-5", "sm:first:pl-0 sm:last:pr-0"],
            item.highlighted && "rounded-md bg-warning/10 ring-2 ring-warning/50",
          )}
          role={item.highlighted ? 'group' : undefined}
          aria-label={item.highlighted ? `${item.label} — investigation focus` : undefined}
        >
          <span className="block text-xs text-muted-foreground">{item.label}</span>
          <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight [font-stretch:88%] lg:text-[1.75rem] lg:leading-8">
            {item.value}
          </div>
          {item.hint && <div className="mt-1 text-xs text-muted-foreground">{item.hint}</div>}
        </div>
        )
      })}
    </div>
  )
}
