import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { Link } from "@/components/ui/link"

export interface PageHeaderProps {
  title: string
  description?: string
  actions?: ReactNode
  back?: { href: string; label: string }
  className?: string
}

export function PageHeader({ title, description, actions, back, className }: PageHeaderProps) {
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-2", className)}>
      <div className="min-w-0 flex-[1_1_12rem] space-y-1">
        {back && (
          <Link
            href={back.href}
            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <span aria-hidden>&larr;</span> {back.label}
          </Link>
        )}
        <h1 className="text-2xl font-semibold tracking-tight lg:text-[1.75rem] lg:leading-9">{title}</h1>
        {description && <p className="text-xs text-muted-foreground sm:text-sm">{description}</p>}
      </div>
      {actions && <div className="flex max-w-full shrink-0 items-center gap-2">{actions}</div>}
    </div>
  )
}
