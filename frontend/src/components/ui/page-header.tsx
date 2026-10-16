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
    <div className={cn("flex items-start justify-between gap-4", className)}>
      <div className="min-w-0 space-y-2">
        {back && (
          <Link
            href={back.href}
            className="text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <span aria-hidden>&larr;</span> {back.label}
          </Link>
        )}
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  )
}
