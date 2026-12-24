import { createContext, useContext, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { createPicker } from './picker.js'
import './picker.css'

type Field = {
  value: string
  onPreview: (color: string | null) => void
  onCommit: (color: string) => void
}

type Target = { current: Field }
type Panel = { picker: ReturnType<typeof createPicker>; target?: Target; draft?: string }

const Context = createContext<{ current: Panel | null } | null>(null)

export function ColorPicker({ children }: { children: ReactNode }) {
  const panel = useRef<Panel | null>(null)
  useLayoutEffect(() => {
    const picker = createPicker({
      activeGet: () => panel.current!.target!.current.value,
      onBegin: () => { panel.current!.draft = undefined },
      activeSet: (color) => {
        const active = panel.current!
        active.draft = color
        active.target!.current.onPreview(color)
      },
      onEnd: () => {
        const active = panel.current!
        const { draft, target } = active
        if (!draft || !target) return
        active.draft = undefined
        target.current.onPreview(null)
        if (draft !== target.current.value) target.current.onCommit(draft)
      },
    })
    panel.current = { picker }
    return () => {
      picker.destroy()
      panel.current = null
    }
  }, [])
  return <Context.Provider value={panel}>{children}</Context.Provider>
}

export function ColorButton({ label, preview, ...field }: Field & { label: string; preview?: string }) {
  const panel = useContext(Context)!
  const target = useRef(field)
  target.current = field
  useLayoutEffect(() => () => {
    const active = panel.current
    if (active?.target !== target) return
    active.picker.close()
    active.target = undefined
  }, [panel])

  return <button type="button" className="color-button" aria-label={label} title={label}
    onClick={(event) => {
      const active = panel.current!
      if (active.target !== target) active.picker.close()
      active.target = target
      active.picker.toggle(event.currentTarget)
    }}>
    <span style={{ '--color': preview ?? field.value } as CSSProperties} />
  </button>
}
