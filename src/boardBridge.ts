import { useEffect, useRef } from 'react'

export type BridgeMedia = { name: string; type: string; base64: string }

export type BoardCommand =
  | { type: 'get_board' }
  | { type: 'create_canvas'; name?: string }
  | { type: 'duplicate_canvas'; canvasId: string; name?: string; width?: number; height?: number; x?: number; y?: number; fit?: 'cover' | 'contain' }
  | { type: 'transform_element'; id: string; x?: number; y?: number; width?: number; height?: number }
  | { type: 'rename_element'; id: string; name: string }
  | { type: 'add_media'; canvasId?: string; name?: string; x?: number; y?: number; media: BridgeMedia }
  | { type: 'set_layer_visibility'; layerId: string; visible: boolean }
  | { type: 'replace_image'; layerId: string; media: BridgeMedia }

export function bridgeFile({ name, type, base64 }: BridgeMedia) {
  const encoded = atob(base64)
  const bytes = Uint8Array.from(encoded, (character) => character.charCodeAt(0))
  return new File([bytes], name, { type })
}

export function useBoardBridge(ready: boolean, execute: (command: BoardCommand) => unknown | Promise<unknown>) {
  const handler = useRef(execute)
  handler.current = execute

  useEffect(() => {
    const hot = import.meta.hot
    if (!hot || !ready) return

    const announce = () => hot.send('board:ready')
    const receive = async ({ id, command }: { id: string; command: BoardCommand }) => {
      try {
        const result = await handler.current(command)
        hot.send('board:result', { id, result })
      } catch (error) {
        hot.send('board:result', { id, error: error instanceof Error ? error.message : String(error) })
      }
    }

    hot.on('board:command', receive)
    hot.on('vite:ws:connect', announce)
    window.addEventListener('focus', announce)
    announce()
    return () => {
      hot.off('board:command', receive)
      hot.off('vite:ws:connect', announce)
      hot.send('board:leave')
      window.removeEventListener('focus', announce)
    }
  }, [ready])
}
