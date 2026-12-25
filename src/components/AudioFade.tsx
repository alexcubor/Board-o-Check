import { useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { curve, fitFade, samples } from '../audioFade'
import { clamp } from '../geometry'
import { strings } from '../i18n'
import type { Fade, TrimRange } from '../types'

type Props = { value?: Fade; range: TrimRange; onChange: (value: Fade) => void }

export function AudioFade({ value = [0, 0], range, onChange }: Props) {
  const length = range[1] - range[0]
  const [preview, setPreview] = useState<Fade>()
  const fade = preview ?? fitFade(value, length)
  const drag = useRef<{ pointer: number; x: number; width: number; start: Fade } | null>(null)

  function update(event: PointerEvent<HTMLButtonElement>, side: 0 | 1, commit = false) {
    const active = drag.current
    if (!active || active.pointer !== event.pointerId) return
    const delta = (event.clientX - active.x) * length / active.width
    const next: Fade = [...active.start]
    next[side] = clamp(active.start[side] + (side ? -delta : delta), 0, length - active.start[1 - side])
    if (!commit) {
      setPreview(next)
      return
    }
    drag.current = null
    setPreview(undefined)
    if (next[side] !== active.start[side]) onChange(next)
  }

  const points = ['0 0', '100% 0']
  for (const side of [1, 0] as const) {
    for (let i = 0; i < samples.length; i++) {
      const t = samples[side ? i : samples.length - 1 - i]
      const x = t * fade[side] / length
      points.push(`${(side ? 1 - x : x) * 100}% ${(1 - curve(t)) * 100}%`)
    }
  }

  return <div className="audio-fade" style={{
    '--rise': `${fade[0] / length * 100}%`,
    '--curve': `polygon(${points.join(',')})`,
    '--fall': `${fade[1] / length * 100}%`,
  } as CSSProperties}>
    {([0, 1] as const).map(side => <button key={side} type="button" className="fade-handle"
      aria-label={side ? strings.fadeOut : strings.fadeIn}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        event.stopPropagation()
        const width = event.currentTarget.parentElement!.getBoundingClientRect().width
        if (!width) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointer: event.pointerId, x: event.clientX, width, start: fade }
      }}
      onPointerMove={event => update(event, side)}
      onPointerUp={event => update(event, side, true)}
      onLostPointerCapture={event => {
        if (drag.current?.pointer !== event.pointerId) return
        drag.current = null
        setPreview(undefined)
      }}
      onDoubleClick={event => {
        event.stopPropagation()
        if (!fade[side]) return
        const next: Fade = [...fade]
        next[side] = 0
        onChange(next)
      }} />)}
  </div>
}
