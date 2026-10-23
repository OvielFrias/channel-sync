import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export interface SectionProps {
  title: ReactNode
  description?: string
  action?: ReactNode
  children: ReactNode
  className?: string
  contentClassName?: string
  /** On lg+, the section fills its flex parent and its content scrolls inside. */
  fill?: boolean
}

export function Section({
  title,
  description,
  action,
  children,
  className,
  contentClassName,
  fill,
}: SectionProps) {
  return (
    <section className={cn("border-t pt-4 first:border-t-0 first:pt-0", fill && "lg:flex lg:min-h-0 lg:flex-col", className)}>
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-[0.9375rem] font-semibold">{title}</h2>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      <div
        className={cn(
          "mt-3",
          fill && "lg:min-h-0 lg:flex-1 lg:overflow-y-auto [scrollbar-width:thin]",
          contentClassName
        )}
      >
        {children}
      </div>
    </section>
  )
}
