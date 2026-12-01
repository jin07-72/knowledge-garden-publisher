import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react"
import { PaneSeparator } from "./PaneSeparator"

const gutterWidth = 10

export function ResizableSplitPane({
  children,
  className,
  label,
  minimumLeading,
  minimumTrailing,
  initialFraction,
}: {
  readonly children: readonly [ReactNode, ReactNode]
  readonly className: string
  readonly label: string
  readonly minimumLeading: number
  readonly minimumTrailing: number
  readonly initialFraction: number
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [fraction, setFraction] = useState(initialFraction)

  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const measure = (): void => setWidth(body.clientWidth)
    measure()
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined
    observer?.observe(body)
    window.addEventListener("resize", measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [])

  const available = Math.max(0, width - gutterWidth)
  const maximum = Math.max(minimumLeading, available - minimumTrailing)
  const leadingWidth = Math.min(maximum, Math.max(minimumLeading, Math.round(available * fraction)))
  const stacked = width > 0 && available < minimumLeading + minimumTrailing

  return (
    <div
      className={className}
      data-split-stacked={stacked ? "" : undefined}
      ref={bodyRef}
      style={
        width > 0 ? ({ "--split-leading-width": `${leadingWidth}px` } as CSSProperties) : undefined
      }
    >
      {children[0]}
      <PaneSeparator
        label={label}
        value={leadingWidth}
        minimum={minimumLeading}
        maximum={maximum}
        onResize={(next) => {
          if (!stacked && available > 0) setFraction(next / available)
        }}
      />
      {children[1]}
    </div>
  )
}
