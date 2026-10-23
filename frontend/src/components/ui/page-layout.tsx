import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** Page root: header, optional KPI strip, then a `PageBody` that fills the viewport on lg+. */
export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-5 lg:min-h-0 lg:flex-1", className)}>{children}</div>
}

export interface PageBodyProps {
  children: ReactNode
  /** Secondary column (lists, controls, settings) — one third of the width, set in a canvas-tinted well on lg+. */
  aside?: ReactNode
  className?: string
}

/** The one body grid every page uses: primary column, plus an optional aside at a fixed 2:1 split. */
export function PageBody({ children, aside, className }: PageBodyProps) {
  return (
    <div
      className={cn(
        "flex flex-col gap-6 lg:grid lg:min-h-0 lg:flex-1 lg:grid-rows-[minmax(0,1fr)] lg:gap-6",
        aside && "lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]",
        className
      )}
    >
      <div className="flex min-w-0 flex-col gap-5 lg:min-h-0">{children}</div>
      {aside && (
        <aside className="flex min-w-0 flex-col gap-5 lg:min-h-0 lg:overflow-y-auto lg:rounded-xl lg:bg-canvas/70 lg:p-5 [scrollbar-width:thin]">{aside}</aside>
      )}
    </div>
  )
}
