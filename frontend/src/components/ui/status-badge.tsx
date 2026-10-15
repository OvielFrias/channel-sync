import { Badge, type BadgeProps } from "@/components/ui/badge"
import type { HealthStatus } from "@/types"

const statusConfig: Record<HealthStatus, { variant: BadgeProps["variant"]; label: string }> = {
  stable: { variant: "success", label: "Stable" },
  warn: { variant: "warning", label: "Stock warning" },
  bad: { variant: "destructive", label: "Needs attention" },
}

export interface StatusBadgeProps {
  status: HealthStatus
  label?: string
  className?: string
}

export function StatusBadge({ status, label, className }: StatusBadgeProps) {
  const config = statusConfig[status]
  return (
    <Badge variant={config.variant} className={className}>
      {label ?? config.label}
    </Badge>
  )
}
