import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface StatProps {
  label: string
  value: ReactNode
  hint?: ReactNode
  delta?: ReactNode
  trend?: "up" | "down" | "flat"
  icon?: ReactNode
  className?: string
}

const trendClass: Record<NonNullable<StatProps["trend"]>, string> = {
  up: "text-success",
  down: "text-destructive",
  flat: "text-muted-foreground",
}

export function Stat({ label, value, hint, delta, trend = "flat", icon, className }: StatProps) {
  return (
    <div className={cn("rounded-xl border bg-card p-4", className)}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs text-muted-foreground">{label}</span>
        {icon && <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>}
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {delta && <span className={cn("text-xs font-medium", trendClass[trend])}>{delta}</span>}
      </div>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
