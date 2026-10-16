import { cn } from "@/lib/utils"
import type { HealthStatus } from "@/types"

const STATUS: Record<HealthStatus, { dot: string; label: string }> = {
  stable: { dot: "bg-success", label: "On track" },
  warn: { dot: "bg-warning", label: "Stock warning" },
  bad: { dot: "bg-destructive", label: "Needs attention" },
}

export interface StatusDotProps {
  status: HealthStatus
  label?: string
  /** Coloured dot only; status text is exposed to screen readers. */
  dotOnly?: boolean
  className?: string
}

export function StatusDot({ status, label, dotOnly, className }: StatusDotProps) {
  const config = STATUS[status]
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
