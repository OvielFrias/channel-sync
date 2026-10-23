import { cn } from "@/lib/utils"
import type { HealthStatus } from "@/types"

const STATUS: Record<HealthStatus, { dot: string; label: string }> = {
  stable: { dot: "bg-success", label: "On track" },
  warn: { dot: "bg-warning", label: "Warning" },
  bad: { dot: "bg-destructive", label: "Needs attention" },
}

const NO_DATA = { dot: "bg-muted-foreground/40", label: "No data" }

export interface StatusDotProps {
  status: HealthStatus
  label?: string
  /** Grey dot labelled "No data" — the client has no spend or revenue in range. */
  noData?: boolean
  /** Coloured dot only; status text is exposed to screen readers. */
  dotOnly?: boolean
  className?: string
}

export function StatusDot({ status, label, noData, dotOnly, className }: StatusDotProps) {
  const config = noData ? NO_DATA : STATUS[status]
  const statusLabel = label ?? config.label
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground",
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", config.dot)} />
      {dotOnly ? <span className="sr-only">{statusLabel}</span> : statusLabel}
    </span>
  )
}
