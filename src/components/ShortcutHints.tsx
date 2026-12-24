import { strings } from '../i18n'
export type ShortcutGesture = { canvasId: string | null }

type Hint = { key: string; label: string; gesture?: boolean; active?: boolean; context?: 'radius' }

type ShortcutHintsProps = {
  gesture: ShortcutGesture | null
  parentLocked: boolean
  erasing: boolean
  maskBrush: boolean
  tracking: boolean
  radius: boolean
  pen: 'pen' | 'drawing' | 'editing' | null
  cropping: boolean
}

export function ShortcutHints({ gesture, parentLocked, erasing, maskBrush, tracking, radius, pen, cropping }: ShortcutHintsProps) {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  const command = mac ? '⌘' : 'Ctrl'
  let hints: Hint[]

  if (erasing) {
    hints = [
      { key: 'Shift + [ / ]', label: strings.eraserSoftnessShortcut },
    ]
    if (maskBrush) hints.push({ key: 'X', label: strings.switchMaskBrush })
  } else if (cropping) {
    hints = [
      { key: 'Enter', label: strings.applyCrop },
      { key: 'Esc', label: strings.cancelCrop },
      { key: 'Shift', label: strings.keepRatio },
      { key: mac ? '⌥' : 'Alt', label: strings.cropCenter },
    ]
  } else if (pen) {
    const alt = mac ? '⌥' : 'Alt'
    if (pen === 'drawing') {
      hints = [
        { key: 'Enter', label: strings.finishPath },
        { key: '●', label: strings.closePath, gesture: true },
        { key: 'Esc', label: strings.exitPen },
      ]
    } else if (pen === 'pen') {
      hints = [{ key: strings.penGesture, gesture: true, label: strings.drawNode }, { key: 'Esc', label: strings.exitPen }]
    } else {
      hints = [
        { key: strings.penGesture, gesture: true, label: strings.editNode },
        { key: 'Shift', label: strings.moveNode },
        { key: alt, label: strings.breakTangent },
        { key: 'C', label: strings.toggleNode },
        { key: strings.penDoubleClick, gesture: true, label: strings.continuePath },
        { key: 'Delete', label: strings.deleteNode },
      ]
    }
  } else if (gesture) {
    hints = [
      {
        key: command,
        label: gesture.canvasId ? strings.keepOnCanvas : strings.keepOnBoard,
        active: parentLocked,
      },
    ]
  } else {
    hints = []
    if (tracking) {
      hints.push(
        { key: command, label: strings.selectTrackPoints },
        { key: 'Delete', label: strings.deleteTrackPoints },
      )
    }
    if (radius) hints.push({ key: mac ? '⌥' : 'Alt', label: strings.roundCorner, context: 'radius' })
    if (!hints.length) return null
  }

  return (
    <ul className={pen || cropping ? 'shortcut-hints is-wrapped' : 'shortcut-hints'} aria-label={strings.shortcuts}>
      {hints.map(({ key, label, active, context, gesture }) => (
        <li key={key} className={active ? 'is-active' : undefined} data-context={context}>
          {gesture ? <span className="shortcut-gesture">{key}</span> : (
            <span className="shortcut-keys">
              {key.split(' ').map((part) => part === '+' || part === '/'
                ? <span key={part}>{part}</span>
                : <kbd key={part}>{part}</kbd>)}
            </span>
          )}
          <span>{label}</span>
        </li>
      ))}
    </ul>
  )
}
