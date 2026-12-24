import { pathData, STROKE } from '../vector'
import type { Camera, Point } from '../types'
import type { PenPath } from '../usePen'

export function PenOverlay({ path, cursor, camera, selected, draft, paint, stroke = STROKE, weight = 2, fill }: {
  path: PenPath
  cursor: Point | null
  camera: Camera
  selected: Set<number>
  draft: boolean
  paint: boolean
  stroke?: string
  weight?: number
  fill?: string
}) {
  const scale = 1 / camera.zoom
  const last = path.nodes.at(-1)
  const tail = draft && last && cursor ? pathData([last, { at: cursor }], false) : ''
  const data = pathData(path.nodes, path.closed)
  return (
    <svg className="pen-overlay" aria-hidden="true">
      <g transform={`scale(${camera.zoom}) translate(${-camera.x} ${-camera.y})`}>
        {paint && <path d={data} fill={path.closed ? fill ?? 'none' : 'none'} stroke={stroke} strokeWidth={weight}
          strokeLinecap="round" strokeLinejoin="round" />}
        <path className="pen-outline" d={data} vectorEffect="non-scaling-stroke" />
        {tail && <path className="pen-tail" d={tail} vectorEffect="non-scaling-stroke" />}
        {path.nodes.map(({ at, incoming, outgoing }, index) => {
          const active = selected.has(index)
          return <g key={index}>
            {active && [incoming, outgoing].map((point, side) => point &&
              <g key={side}>
                <path className="pen-tangent" d={`M${at.x} ${at.y}L${point.x} ${point.y}`} vectorEffect="non-scaling-stroke" />
                <circle className="pen-control" cx={point.x} cy={point.y} r={3.5 * scale} vectorEffect="non-scaling-stroke" />
              </g>
            )}
            <circle className={active ? 'pen-anchor is-active' : 'pen-anchor'} data-pen-node={index}
              cx={at.x} cy={at.y} r={(draft && index === 0 && path.nodes.length >= 3 ? 5 : 4) * scale}
              vectorEffect="non-scaling-stroke" />
          </g>
        })}
      </g>
    </svg>
  )
}
