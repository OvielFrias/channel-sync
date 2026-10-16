import type { AnchorHTMLAttributes, MouseEvent } from "react"
import { navigate } from "@/lib/router"

export type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }

/** A real `<a href>` that intercepts plain left-clicks and routes client-side. */
export function Link({ href, onClick, ...props }: LinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented) return
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(href)
  }

  return <a href={href} onClick={handleClick} {...props} />
}
