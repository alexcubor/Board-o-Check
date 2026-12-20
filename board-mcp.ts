import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Plugin, WebSocketClient } from 'vite'
import { z } from 'zod'
import type { BoardCommand, BridgeMedia } from './src/boardBridge'

const imageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'], ['.svg', 'image/svg+xml'],
])
const videoTypes = new Map([
  ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.webm', 'video/webm'],
  ['.ogg', 'video/ogg'], ['.ogv', 'video/ogg'], ['.mov', 'video/quicktime'],
])
const maxFileSize = 25 * 1024 * 1024

async function loadMedia(path: string, root: string, imageOnly = false): Promise<BridgeMedia> {
  if (!isAbsolute(path)) throw new Error('Provide an absolute file path.')
  const file = await realpath(path)
  const allowedRoots = [await realpath(root), resolve(homedir(), '.codex', 'generated_images')]
  const allowed = allowedRoots.some((directory) => {
    const subpath = relative(directory, file)
    return subpath && subpath !== '..' && !subpath.startsWith(`..${sep}`) && !isAbsolute(subpath)
  })
  if (!allowed) throw new Error('Put the file in the project workspace or Codex generated_images directory.')

  const ext = extname(file).toLowerCase()
  const type = imageTypes.get(ext) ?? (imageOnly ? undefined : videoTypes.get(ext))
  if (!type) throw new Error(imageOnly ? 'Expected a supported image file.' : 'Expected a supported image or video file.')

  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size === 0 || info.size > maxFileSize) {
      throw new Error('Expected a non-empty media file no larger than 25 MiB.')
    }
    const content = Buffer.alloc(info.size)
    let offset = 0
    while (offset < content.length) {
      const { bytesRead } = await handle.read(content, offset, content.length - offset)
      if (!bytesRead) throw new Error('The file changed while being read.')
      offset += bytesRead
    }
    return { name: basename(file), type, base64: content.toString('base64') }
  } finally {
    await handle.close()
  }
}

function createServer(send: (command: BoardCommand) => Promise<unknown>, root: string) {
  const server = new McpServer({ name: 'Board’o’Check', version: '0.1.0' })
  const name = z.string().trim().min(1).max(80)
  const id = z.string().min(1).max(128)
  const path = z.string().min(1).max(4096).describe('Absolute path within the project workspace or Codex generated_images.')
  const coordinate = z.number().finite().int().min(-100_000).max(100_000)

  async function run(command: () => BoardCommand | Promise<BoardCommand>) {
    try {
      const result = await send(await command())
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }
    }
  }

  server.registerTool('get_board', {
    description: 'List the open Board’o’Check document, its canvases and media layers, their IDs and geometry, hidden layers, and current selection. Layers with hidden: true are invisible.',
    annotations: { readOnlyHint: true },
  }, () => run(() => ({ type: 'get_board' })))

  server.registerTool('create_canvas', {
    description: 'Create and select a new canvas on the open board.',
    inputSchema: { name: name.optional() },
    annotations: { destructiveHint: false },
  }, (args) => run(() => ({ type: 'create_canvas', ...args })))

  const size = z.number().int().min(80).max(32768).optional()
  server.registerTool('duplicate_canvas', {
    description: 'Duplicate a canvas with all layers. Uniform centered scaling, cover by default. Position is the new top left in board pixels.',
    inputSchema: { canvasId: id, name: name.optional(), x: coordinate.optional(), y: coordinate.optional(),
      width: size, height: size, fit: z.enum(['cover', 'contain']).optional() },
    annotations: { destructiveHint: false },
  }, args => run(() => ({ type: 'duplicate_canvas', ...args })))

  const position = z.number().finite().min(-100000).max(100000).optional()
  const dimension = z.number().finite().min(1).max(32768).optional()
  server.registerTool('transform_element', {
    description: 'Set top-left position or dimensions in pixels. Layers use canvas-relative coordinates and one dimension to keep proportions. Canvas resize keeps layers unchanged.',
    inputSchema: { id, x: position, y: position, width: dimension, height: dimension },
    annotations: { destructiveHint: false },
  }, args => run(() => ({ type: 'transform_element', ...args })))

  server.registerTool('rename_element', {
    description: 'Rename a canvas, image layer, or video layer by ID. Use get_board to find IDs.',
    inputSchema: { id, name },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, (args) => run(() => ({ type: 'rename_element', ...args })))

  server.registerTool('add_media', {
    description: 'Insert a local image or video. Omit canvasId to use the selected canvas or create one. Coordinates are the layer center in canvas pixels. The file limit is 25 MiB.',
    inputSchema: { path, canvasId: id.optional(), name: name.optional(), x: coordinate.optional(), y: coordinate.optional() },
    annotations: { destructiveHint: false },
  }, ({ path: file, ...args }) => run(async () => ({ type: 'add_media', ...args, media: await loadMedia(file, root) })))

  server.registerTool('set_layer_visibility', {
    description: 'Show or hide an image or video layer by ID. Use get_board to find IDs. Hidden layers are kept in the document.',
    inputSchema: { layerId: id, visible: z.boolean() },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, (args) => run(() => ({ type: 'set_layer_visibility', ...args })))

  server.registerTool('replace_image', {
    description: 'Replace an image or video layer with a local image. Keep the layer ID, name, size, position, order and blend mode. Undo restores the previous media.',
    inputSchema: { layerId: id, path },
    annotations: { destructiveHint: false },
  }, ({ layerId, path: file }) => run(async () => ({
    type: 'replace_image', layerId, media: await loadMedia(file, root, true),
  })))

  return server
}

export function boardMcp(): Plugin {
  return {
    name: 'board-mcp',
    apply: 'serve',
    configureServer(vite) {
      const clients = new Set<WebSocketClient>()
      const observed = new WeakSet<WebSocketClient>()
      let activeRequest: {
        id: string
        client: WebSocketClient
        finish: (error?: string, result?: unknown) => void
      } | undefined

      vite.ws.on('board:ready', (_, client) => {
        if (!observed.has(client)) {
          observed.add(client)
          client.socket.once('close', () => clients.delete(client))
        }
        clients.delete(client)
        clients.add(client)
      })
      vite.ws.on('board:leave', (_, client) => clients.delete(client))
      vite.ws.on('board:result', (message: { id: string; error?: string; result?: unknown }, client) => {
        const request = activeRequest
        if (request && request.id === message?.id && request.client === client) {
          request.finish(typeof message.error === 'string' ? message.error : undefined, message.result)
        }
      })

      function send(command: BoardCommand): Promise<unknown> {
        if (activeRequest) throw new Error('Board’o’Check is processing another request. Retry shortly.')
        const client = Array.from(clients).at(-1)
        if (!client || client.socket.readyState !== 1) {
          throw new Error('Open the Board’o’Check browser tab and wait for it to load.')
        }
        return new Promise((resolve, reject) => {
          const id = randomUUID()
          const onClose = () => finish('The Board’o’Check tab disconnected. Check get_board before retrying a change.')
          const timer = setTimeout(() => finish('The Board’o’Check tab did not respond. Check get_board before retrying a change.'), 25_000)
          function finish(error?: string, result?: unknown) {
            clearTimeout(timer)
            client?.socket.off('close', onClose)
            activeRequest = undefined
            if (error) reject(new Error(error))
            else resolve(result)
          }
          activeRequest = { id, client, finish }
          client.socket.once('close', onClose)
          try {
            client.send('board:command', { id, command })
          } catch {
            onClose()
          }
        })
      }

      vite.middlewares.use((request, response, next) => {
        if (request.url?.split('?')[0] !== '/mcp') return next()
        const peer = request.socket.remoteAddress
        if (
          !peer || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer) ||
          !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host ?? '') ||
          request.headers.origin !== undefined || request.headers['sec-fetch-site'] !== undefined
        ) {
          response.writeHead(403).end()
          return
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { Allow: 'POST' }).end()
          return
        }
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
          response.writeHead(415).end()
          return
        }
        const server = createServer(send, vite.config.root)
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        response.once('close', () => { void server.close() })
        void server.connect(transport).then(() => transport.handleRequest(request, response)).catch(() => {
          if (!response.headersSent) response.writeHead(500).end()
        })
      })
    },
  }
}
