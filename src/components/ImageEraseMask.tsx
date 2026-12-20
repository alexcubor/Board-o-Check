import { memo } from 'react'
import { ERASER_SOFT_EDGE, type EraseStroke } from '../eraser'

const BANDS = 12

const StrokeShape = memo(function StrokeShape({ stroke }: { stroke: EraseStroke }) {
  const { diameter, softness, points } = stroke
  const [x, y] = points[0]
  const line = 'M' + points.map((point) => point.join(',')).join(' L')
  if (!softness) {
    return points.length === 1
      ? <circle cx={x} cy={y} r={diameter / 2} fill="black" />
      : <path d={line} fill="none" stroke="black" strokeWidth={diameter} strokeLinecap="round" strokeLinejoin="round" />
  }

  let previousOpacity = 0
  return Array.from({ length: BANDS }, (_, index) => {
    const progress = (index + 1) / BANDS
    const width = diameter * (1 - ERASER_SOFT_EDGE * softness / 100 * index / (BANDS - 1))
    const totalOpacity = progress * progress * (3 - 2 * progress)
    const opacity = (totalOpacity - previousOpacity) / (1 - previousOpacity)
    previousOpacity = totalOpacity
    return points.length === 1
      ? <circle key={index} cx={x} cy={y} r={width / 2} fill="black" opacity={opacity} />
      : <path key={index} d={line} fill="none" stroke="black" strokeWidth={width}
          strokeLinecap="round" strokeLinejoin="round" opacity={opacity} />
  })
})

type Props = {
  id: string
  width: number
  height: number
  displayWidth: number
  displayHeight: number
  flush: boolean
  strokes?: EraseStroke[]
  draft?: EraseStroke
}

export const ImageEraseMask = memo(function ImageEraseMask({ id, width, height, displayWidth, displayHeight, flush, strokes, draft }: Props) {
  return (
    <svg className="image-erase-mask" aria-hidden="true" width="0" height="0">
      <defs>
        <mask id={id} x="0" y="0" width="1" height="1" maskUnits="objectBoundingBox" maskContentUnits="userSpaceOnUse">
          <rect width={displayWidth} height={displayHeight} fill="white" />
          <svg width={displayWidth} height={displayHeight} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio={flush ? 'xMidYMid slice' : 'xMidYMid meet'}>
            {strokes?.map((stroke, index) => <StrokeShape key={index} stroke={stroke} />)}
            {draft && <StrokeShape stroke={draft} />}
          </svg>
        </mask>
      </defs>
    </svg>
  )
})
