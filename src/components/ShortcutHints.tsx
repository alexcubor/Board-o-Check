import { strings } from '../i18n'
export type ShortcutGesture = { canvasId: string | null }

type Hint = { key: string; label: string; active?: boolean }

type ShortcutHintsProps = {
  gesture: ShortcutGesture | null
  resize: 'layer' | 'frame' | null
  parentLocked: boolean
  erasing: boolean
  maskBrush: boolean
}

export function ShortcutHints({ gesture, resize, parentLocked, erasing, maskBrush }: ShortcutHintsProps) {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  const command = mac ? '⌘' : 'Ctrl'
  let hints: Hint[]

  if (erasing) {
    hints = [
      { key: '[ / ]', label: strings.eraserSizeShortcut },
      { key: 'Shift + [ / ]', label: strings.eraserSoftnessShortcut },
    ]
    if (maskBrush) hints.push({ key: 'X', label: strings.switchMaskBrush })
  } else if (gesture) {
    hints = [
      {
        key: command,
        label: gesture.canvasId ? strings.keepOnCanvas : strings.keepOnBoard,
        active: parentLocked,
      },
    ]
  } else if (resize) {
    hints = [{ key: mac ? '⌥' : 'Alt', label: strings.resizeFromCenter }]
    if (resize === 'layer') hints.push({ key: command, label: strings.cropLayer })
  } else {
    return null
  }

  return (
    <ul className={resize && !gesture && !erasing ? 'shortcut-hints is-resize' : 'shortcut-hints'} aria-label={strings.shortcuts}>
      {hints.map(({ key, label, active }) => (
        <li key={key} className={active ? 'is-active' : undefined}>
          <kbd>{key}</kbd>
          <span>{label}</span>
        </li>
      ))}
    </ul>
  )
}
