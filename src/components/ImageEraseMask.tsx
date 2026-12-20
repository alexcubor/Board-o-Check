import { memo } from 'react'
import { eraserBands, type EraseStroke } from '../eraser'

const StrokeShape = memo(function StrokeShape({ stroke }: { stroke: EraseStroke }) {
  const { points } = stroke
  const [x, y] = points[0]
  const line = 'M' + points.map((point) => point.join(',')).join(' L')
  return eraserBands(stroke).map(({ width, opacity }, index) => points.length === 1
    ? <circle key={index} cx={x} cy={y} r={width / 2} fill="black" opacity={opacity} />
    : <path key={index} d={line} fill="none" stroke="black" strokeWidth={width}
        strokeLinecap="round" strokeLinejoin="round" opacity={opacity} />,
  )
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
