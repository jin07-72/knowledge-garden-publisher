import { useRef, useState } from "react"

export function PaneSeparator({
  label,
  value,
  minimum,
  maximum,
  onResize,
}: {
  readonly label: string
  readonly value: number
  readonly minimum: number
  readonly maximum: number
  readonly onResize: (value: number) => void
}): React.JSX.Element {
  const drag = useRef<{ pointerId: number; x: number; value: number } | undefined>(undefined)
  const [dragging, setDragging] = useState(false)
  const clamp = (next: number): number => Math.min(maximum, Math.max(minimum, next))
  const finishDrag = (pointerId: number): void => {
    if (drag.current?.pointerId !== pointerId) return
    drag.current = undefined
    setDragging(false)
  }
  return (
    <div
      className="pane-separator"
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={value}
      data-dragging={dragging ? "" : undefined}
      tabIndex={0}
      onKeyDown={(event) => {
        const targets: Record<string, number | undefined> = {
          ArrowLeft: value - 12,
          ArrowRight: value + 12,
          Home: minimum,
          End: maximum,
        }
        const target = targets[event.key]
        if (typeof target !== "number") return
        event.preventDefault()
        onResize(clamp(target))
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return
        drag.current = { pointerId: event.pointerId, x: event.clientX, value }
        setDragging(true)
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }}
      onPointerMove={(event) => {
        const activeDrag = drag.current
        if (!activeDrag || activeDrag.pointerId !== event.pointerId) return
        onResize(clamp(activeDrag.value + event.clientX - activeDrag.x))
      }}
      onPointerUp={(event) => finishDrag(event.pointerId)}
      onPointerCancel={(event) => finishDrag(event.pointerId)}
      onLostPointerCapture={(event) => finishDrag(event.pointerId)}
    />
  )
}
