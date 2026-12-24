export function createPicker(options: {
  activeGet: () => string
  activeSet: (value: string) => void
  onBegin: () => void
  onEnd: () => void
}): {
  close: () => void
  toggle: (element: HTMLElement) => void
  sync: () => void
  destroy: () => void
}
