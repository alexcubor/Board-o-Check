import { strings } from '../i18n'
export type ShortcutGesture =
  | { type: 'layer'; canvasId: string | null }
  | { type: 'transform' }
  | { type: 'pan' }

type Hint = { key: string; label: string; active?: boolean }

type ShortcutHintsProps = {
  selection: 'layer' | 'canvas' | 'board'
  gesture: ShortcutGesture | null
  parentLocked: boolean
  erasing: boolean
}

export function ShortcutHints({ selection, gesture, parentLocked, erasing }: ShortcutHintsProps) {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  const command = mac ? '⌘' : 'Ctrl'
  const option = mac ? '⌥' : 'Alt'
  const duplicate = { key: option, label: strings.duplicateDrag }
  let hints: Hint[]

  if (erasing) {
    hints = [
      { key: '[ / ]', label: strings.eraserSizeShortcut },
      { key: 'Shift + [ / ]', label: strings.eraserSoftnessShortcut },
    ]
  } else if (gesture?.type === 'layer') {
    hints = [
      {
        key: command,
        label: gesture.canvasId ? strings.keepOnCanvas : strings.keepOnBoard,
        active: parentLocked,
      },
    ]
  } else if (gesture) {
    return null
  } else if (selection === 'layer') {
    hints = [duplicate, { key: '[ / ]', label: strings.layerOrder }]
  } else if (selection === 'canvas') {
    hints = [duplicate]
  } else {
    return null
  }

  return (
    <ul className="shortcut-hints" aria-label={strings.shortcuts}>
      {hints.map(({ key, label, active }) => (
        <li key={key} className={active ? 'is-active' : undefined}>
          <kbd>{key}</kbd>
          <span>{label}</span>
        </li>
      ))}
    </ul>
  )
}
