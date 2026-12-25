import type { CanvasPsd } from './canvasPsd'
import { desktopRememberedFolder, forgetDesktop, type BoardDirectory, type FolderDirectory } from './folderAccess'
import { strings } from './i18n'
import { layerAssetIds, mediaLabel } from './media'
import { readCanvas, readLayer } from './storage'
import { readSvg, writeSvg } from './svg'
import type { BoardDocument, LayerItem } from './types'

const SCENE = 'Board.json'
const CANVASES = 'Холсты'
const BOARD = 'Вне холстов'
const format = 'board-o-check'
const legacyFormat = 'boardochek'
const foldersDb = 'board-o-check-folders'
const legacyFoldersDb = 'boardochek-folders'
type MediaEntry = {
  id: string
  canvasId: string | null
  name: string
  type: string
  hash?: string
}

type Scene = BoardDocument & {
  format: typeof format
  version: 1 | 2
  boardId?: string
  revision: string
  folders: Record<string, string>
  files: MediaEntry[]
  psds?: Record<string, CanvasPsd>
  svgs?: Record<string, CanvasPsd>
}

function dirname(path: string) {
  return path.slice(0, path.lastIndexOf('/'))
}

function assetKey(canvasId: string | null, id: string) {
  return JSON.stringify([canvasId, id])
}

function cleanName(value: string) {
  return value.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '')
}

function isSegment(value: unknown): value is string {
  return typeof value === 'string' && value !== '.' && value !== '..' && value.length > 0 &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(value)
}

function isMissing(error: unknown) {
  return error instanceof DOMException && error.name === 'NotFoundError'
}

async function sceneText(folder: FolderDirectory) {
  try {
    return await (await (await folder.getFileHandle(SCENE)).getFile()).text()
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

function readScene(text: string): Scene {
  const value = JSON.parse(text) as (Partial<Omit<Scene, 'format'>> & { format?: string }) | null
  if (
    !value || (value.format !== format && value.format !== legacyFormat) || (value.version !== 1 && value.version !== 2) || typeof value.revision !== 'string' ||
    !Array.isArray(value.canvases) || !Array.isArray(value.layers) || !Array.isArray(value.files) ||
    !value.folders || typeof value.folders !== 'object'
  ) throw new Error(strings.folderFormat)

  const files = new Map(value.files.map((file) => [assetKey(file.canvasId, file.id), file.name]))
  const canvases = value.canvases.map((canvas) => {
    const file = canvas.sourcePath ?? value.svgs?.[canvas.id]?.name ?? value.psds?.[canvas.id]?.name
    return readCanvas({ ...canvas, name: file ? mediaLabel(file.split('/').at(-1)!, file) : canvas.name })
  })
  const layers = value.layers.map((layer) => {
    const file = layer.sourcePath ?? files.get(assetKey(layer.canvasId, layer.mediaId ?? layer.id))
    const name = file ? mediaLabel(file.split('/').at(-1)!, file) : layer.name
    return readLayer({ ...layer, name: name ?? (layer.canvasId && value.psds?.[layer.canvasId] ? '' : undefined) })
  })
  const canvasIds = new Set(canvases.map((canvas) => canvas?.id))
  const layerIds = new Set(layers.map((layer) => layer?.id))
  if (
    canvases.some((canvas) => !canvas) || canvasIds.size !== canvases.length ||
    layers.some((layer) => !layer || (layer.canvasId !== null && !canvasIds.has(layer.canvasId))) ||
    layerIds.size !== layers.length ||
    value.canvases.some(({ id }) => Object.hasOwn(value.folders!, id)
      ? !isSegment(value.folders![id])
      : value.version !== 2 || value.files!.some((file) => file?.canvasId === id)) ||
    value.files.some((file) => !file || typeof file.id !== 'string' || typeof file.type !== 'string' ||
      !isSegment(file.name) || (file.canvasId !== null && !canvasIds.has(file.canvasId)))
  ) throw new Error(strings.folderTree)

  if (value.version === 2 && (!value.psds || value.canvases.some(({ id }) => {
    const svg = value.svgs?.[id]
    if (svg) return Boolean(value.psds?.[id]) || !isSegment(svg.name) || !svg.name.endsWith('.svg') || !/^[a-f0-9]{64}$/.test(svg.hash)
    const psd = value.psds?.[id]
    return !psd || !isSegment(psd.name) || !psd.name.endsWith('.psd') ||
      !/^[a-f0-9]{64}$/.test(psd.hash) || !psd.assets || !psd.layers
  }))) throw new Error(strings.folderTree)

  const folders = Object.fromEntries(value.canvases.filter(({ id }) => Object.hasOwn(value.folders!, id))
    .map(({ id }) => [id, value.folders![id]]))
  const boardId = typeof value.boardId === 'string' ? value.boardId : undefined
  return { ...value, format, boardId, folders, canvases: canvases as BoardDocument['canvases'], layers: layers as LayerItem[] } as Scene
}

function assetFolderParts(scene: Scene, canvasId: string | null) {
  if (canvasId === null) return [BOARD]
  return Object.hasOwn(scene.folders, canvasId) ? [CANVASES, scene.folders[canvasId]] : [CANVASES]
}

async function assetFolder(folder: FolderDirectory, scene: Scene, canvasId: string | null, create = false) {
  for (const part of assetFolderParts(scene, canvasId)) folder = await folder.getDirectoryHandle(part, { create })
  return folder
}

async function writeFile(
  handle: Awaited<ReturnType<FolderDirectory['getFileHandle']>>,
  content: Blob | string,
  expected?: string,
) {
  if ('writeContents' in handle) return handle.writeContents(content, expected)
  const writer = await handle.createWritable({ mode: 'exclusive' } as FileSystemCreateWritableOptions)
  try {
    if (expected && /^(psd|svg):/.test(expected)) {
      const file = await handle.getFile()
      const current = file.size ? await (await import('./canvasPsd')).psdHash(await file.arrayBuffer()) : ''
      if (current !== expected.slice(4)) throw new Error(strings.psdChanged(file.name))
    } else if (expected !== undefined && await (await handle.getFile()).text() !== expected) {
      throw new Error(strings.folderChanged)
    }
    await writer.write(content)
    await writer.close()
  } catch (error) {
    await writer.abort().catch(() => undefined)
    throw error
  }
}

function comparableName(name: string) {
  return name.normalize('NFC').toLowerCase()
}

function isVector(layers: LayerItem[]) {
  return layers.length > 0 && layers.every((layer) => layer.kind === 'vector' && layer.vector)
}

async function namesIn(folder: FolderDirectory) {
  const names = new Set<string>()
  if (folder.names) {
    for (const name of await folder.names()) names.add(comparableName(name))
  } else {
    for await (const name of (folder as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }).keys()) {
      names.add(comparableName(name))
    }
  }
  return names
}

function chooseName(names: Set<string>, base: string, ext: string, current?: string) {
  let name = base + ext
  for (let suffix = 2; names.has(comparableName(name)) && name !== current; suffix++) {
    name = base + ' (' + suffix + ')' + ext
  }
  names.add(comparableName(name))
  return name
}

export class FolderProject {
  readonly linked = new Map<string, CanvasPsd>()
  private readonly paths = new Map<string, string>()
  private readonly removed = new Map<string, { token: string; entry: MediaEntry; folder?: string }>()
  private readonly frames = new Map<string, { token: string; entry: CanvasPsd; folder?: string; signature?: string }>()

  async renameLink(from: string, to: string) {
    if (!this.folder.renameLink) throw new Error(strings.linkDesktop)
    if (dirname(from) !== dirname(to)) throw new Error(strings.writeDenied)
    const result = await this.folder.renameLink(from, to.slice(to.lastIndexOf('/') + 1))
    for (const [id, path] of this.paths) {
      if (path === from) this.paths.set(id, result)
    }
    return result
  }

  private track(doc: BoardDocument) {
    for (const item of [...doc.canvases, ...doc.layers]) {
      if (item.sourcePath) this.paths.set(item.id, item.sourcePath)
    }
  }

  private assets(layer: LayerItem, codec?: typeof import('./canvasPsd')) {
    const linked = layer.canvasId && this.linked.get(layer.canvasId)
    const source = linked && linked.layers[layer.id]
    const embedded = codec && layer.canvasId !== null && !linked ? new Set(codec.psdLayerAssets(layer)) : undefined
    return layerAssetIds(layer).filter((id) => (!embedded?.has(id) || (layer.projectFile && id === (layer.mediaId ?? layer.id))) && id !== (source && source.mediaId) &&
      !(layer.sourcePath && id === (layer.mediaId ?? layer.id)))
  }
  private needsSave = false
  private scene: Scene | null = null
  private text: string | null = null
  private readonly psdSignatures = new Map<string, string>()
  private readonly pendingPsds = new Map<string, { folder?: string; signature: string; entry: CanvasPsd }>()

  get canMigrateToPsd() { return this.scene?.version === 1 }

  get needsLayout() {
    if (this.needsSave) return true
    const scene = this.scene
    if (!scene || scene.version !== 2 || this.psdSignatures.size !== scene.canvases.length) return false
    const external = new Set(scene.files.map((file) => file.canvasId))
    return scene.files.some(({ name }) => / — [a-f0-9-]{36}\.[a-z0-9]+$/i.test(name)) ||
      Object.keys(scene.folders).some((id) => !external.has(id) || / — [a-f0-9]{8}$/i.test(scene.folders[id])) ||
      scene.canvases.some(({ id, sourcePath }) => !sourcePath &&
        / — [a-f0-9-]{36}\.(svg|psd)$/i.test((scene.psds?.[id] ?? scene.svgs?.[id])?.name ?? '')) ||
      scene.canvases.some(({ id, sourcePath }) => !sourcePath && scene.psds?.[id] &&
        isVector(scene.layers.filter((layer) => layer.canvasId === id)))
  }

  constructor(readonly folder: BoardDirectory) {}

  get viewKey() {
    const scene = this.scene
    const id = this.folder.path || (scene?.boardId ?? scene?.canvases[0]?.id ?? scene?.layers[0]?.id ?? '')
    return JSON.stringify(['folder', this.folder.name, id])
  }

  layerFilePath(layer: LayerItem, direct?: string) {
    const scene = this.scene
    if (layer.sourcePath) return layer.sourcePath
    const root = (this.folder.path ?? this.folder.name).replace(/\/$/, '')
    if (layer.canvasId) {
      const canvas = scene?.canvases.find(({ id }) => id === layer.canvasId)
      const entry = scene?.psds?.[layer.canvasId] ?? scene?.svgs?.[layer.canvasId]
      const path = canvas?.sourcePath ?? (scene && entry
        ? [root, ...assetFolderParts(scene, layer.canvasId), entry.name].join('/') : direct)
      if (path) return path + ' — ' + layer.name
    }
    const file = scene?.files.find((entry) => entry.id === (layer.mediaId ?? layer.id) && entry.canvasId === layer.canvasId)
    return scene && file ? [root, ...assetFolderParts(scene, file.canvasId), file.name].join('/') : direct
  }

  async open() {
    this.text = await sceneText(this.folder)
    if (this.text === null) return null
    try {
      this.scene = readScene(this.text)
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error(strings.folderRead)
      throw error
    }

    const scene = this.scene
    const { canvases, layers, files } = scene
    const entries = new Map(files.map((entry) => [assetKey(entry.canvasId, entry.id), entry]))
    const media = new Map<string, Blob>()
    const codec = this.scene.version === 2 ? await import('./canvasPsd') : undefined
    for (const canvas of canvases) {
      if (canvas.sourcePath) {
        const entry = this.scene.psds?.[canvas.id]
        if (!entry || !this.folder.readLink) throw new Error(strings.missingLayerFile(canvas.sourcePath))
        this.linked.set(canvas.id, entry)
      }
    }
    const remaining: LayerItem[] = []
    const absent = new Set<string>()
    const loadLayer = async (layer: LayerItem) => {
      const main = layer.mediaId ?? layer.id
      if (layer.sourcePath) {
        if (!this.folder.readLink) throw new Error(strings.missingLayerFile(layer.sourcePath))
        try {
          const file = await this.folder.readLink(layer.sourcePath)
          if (layer.kind !== 'vector') media.set(main, file)
        } catch (error) {
          if (!isMissing(error)) throw error
          this.needsSave = true
          return
        }
      }
      let kept = layer
      for (const id of this.assets(layer, codec)) {
        const key = assetKey(layer.canvasId, id)
        const entry = entries.get(key)
        if (!entry) throw new Error(strings.missingEntry(layer.name))
        if (!absent.has(key) && !media.has(id)) {
          try {
            const directory = await assetFolder(this.folder, scene, entry.canvasId)
            const file = await (await directory.getFileHandle(entry.name)).getFile()
            media.set(id, new File([await file.arrayBuffer()], entry.name, { type: entry.type || file.type }))
          } catch (error) {
            if (!isMissing(error)) throw error
            absent.add(key)
            this.needsSave = true
          }
        }
        if (!absent.has(key)) continue
        if (id === main) break
        if (id === layer.pixelMaskId) kept = { ...kept, pixelMaskId: undefined, maskDisabled: undefined }
        else kept = { ...kept, liquifyMesh: undefined }
      }
      if (!absent.has(assetKey(layer.canvasId, main))) return kept
    }
    for (const layer of layers) {
      if (layer.kind !== 'audio' && layer.canvasId && this.scene.svgs?.[layer.canvasId]) {
        this.needsSave = true
        continue
      }
      const loaded = await loadLayer(layer)
      if (loaded) remaining.push(loaded)
    }

    if (!codec) return { doc: { canvases, layers: remaining }, media }
    const reopenedCanvases = []
    const stacks = new Map<string, LayerItem[]>()
    for (const canvas of canvases) {
      const stack = remaining.filter((layer) => layer.canvasId === canvas.id && layer.kind !== 'audio')
      const svg = this.scene.svgs?.[canvas.id]
      const entry = this.scene.psds![canvas.id]
      let buffer: ArrayBuffer
      try {
        if (canvas.sourcePath) {
          buffer = await (await this.folder.readLink!(canvas.sourcePath)).arrayBuffer()
        } else {
          const directory = await assetFolder(this.folder, this.scene, canvas.id)
          const handle = await directory.getFileHandle((svg ?? entry).name)
          buffer = handle.readBuffer ? await handle.readBuffer() : await (await handle.getFile()).arrayBuffer()
        }
      } catch (error) {
        if (!isMissing(error)) throw error
        this.needsSave = true
        this.linked.delete(canvas.id)
        continue
      }
      if (svg) {
        const hash = await codec.psdHash(buffer)
        const source = new TextDecoder().decode(buffer)
        const parsed = readSvg(source, true)
        if (!parsed) throw new Error(strings.psdChanged(svg.name))
        const external = hash !== svg.hash
        const stack: LayerItem[] = []
        for (const layer of parsed.layers) {
          const loaded = await loadLayer({ ...layer, canvasId: canvas.id })
          if (loaded) stack.push(loaded)
        }
        const updated = external ? { ...canvas, width: parsed.width, height: parsed.height } : canvas
        reopenedCanvases.push(updated)
        stacks.set(canvas.id, stack)
        if (external) {
          this.scene.svgs![canvas.id] = { ...svg, hash }
          this.needsSave = true
        }
        if (stack.length === parsed.layers.length) this.psdSignatures.set(canvas.id, codec.psdSignature(updated, stack))
        continue
      }
      const result = await codec.readCanvasPsd(buffer, entry, canvas, stack, media)
      if (canvas.sourcePath) this.linked.set(canvas.id, result.entry)
      reopenedCanvases.push(result.canvas)
      stacks.set(canvas.id, result.layers)
      this.scene.psds![canvas.id] = result.entry
      if (result.entry === entry) this.psdSignatures.set(canvas.id, codec.psdSignature(canvas, result.layers))
    }
    const reopenedLayers = remaining.flatMap((layer) => {
      if (layer.canvasId === null) return [layer]
      if (layer.kind === 'audio') return stacks.has(layer.canvasId) ? [layer] : []
      const next = stacks.get(layer.canvasId)?.shift()
      return next ? [next] : []
    })
    for (const stack of stacks.values()) reopenedLayers.push(...stack)
    const doc = { canvases: reopenedCanvases, layers: reopenedLayers }
    this.track(doc)
    return { doc, media }
  }

  async save(doc: BoardDocument, media: Map<string, Blob>, migrateToPsd = false) {
    const currentText = await sceneText(this.folder)
    if (currentText !== this.text) throw new Error(strings.folderChanged)
    for (const item of [...doc.canvases, ...doc.layers]) {
      const current = this.paths.get(item.id)
      if (current && item.sourcePath && current !== item.sourcePath) await this.renameLink(current, item.sourcePath)
    }
    this.track(doc)
    const previous = this.scene
    const boardId = previous?.boardId ?? previous?.canvases[0]?.id ?? previous?.layers[0]?.id
      ?? (previous ? '' : crypto.randomUUID())
    const usePsd = migrateToPsd || !previous || previous.version === 2
    const codec = usePsd ? await import('./canvasPsd') : undefined
    const next: Scene = { format, version: usePsd ? 2 : 1, boardId, revision: crypto.randomUUID(),
      ...doc, folders: {}, files: [], psds: usePsd ? Object.create(null) : undefined, svgs: usePsd ? Object.create(null) : undefined }
    const external = new Set<string>()
    const assets = doc.layers.map((layer) => {
      const ids = this.assets(layer, codec)
      if (layer.canvasId !== null && ids.length) external.add(layer.canvasId)
      return { layer, ids }
    })
    const root = doc.canvases.some((canvas) => !canvas.sourcePath || external.has(canvas.id))
      ? await this.folder.getDirectoryHandle(CANVASES, { create: true }) : undefined
    const names = root ? await namesIn(root) : new Set<string>()
    for (const canvas of doc.canvases) {
      if (codec && !external.has(canvas.id)) continue
      const base = cleanName(canvas.name) || 'Холст'
      const archived = this.frames.get(canvas.id)
      const name = chooseName(names, base, '', previous?.folders[canvas.id] ?? archived?.folder)
      Object.defineProperty(next.folders, canvas.id, { value: name, enumerable: true })
    }

    if (codec) {
      for (const canvas of doc.canvases) {
        const layers = doc.layers.filter((layer) => layer.canvasId === canvas.id && layer.kind !== 'audio')
        const signature = codec.psdSignature(canvas, layers)
        if (canvas.sourcePath) {
          const entry = this.linked.get(canvas.id)
          if (!entry) throw new Error(strings.missingLayerFile(canvas.sourcePath))
          next.psds![canvas.id] = { ...entry, name: canvas.sourcePath.split('/').at(-1)! }
          this.psdSignatures.set(canvas.id, signature)
          continue
        }
        const vector = isVector(layers)
        const ext = vector ? 'svg' : 'psd'
        const prior = vector ? previous?.svgs?.[canvas.id] : previous?.psds?.[canvas.id]
        const entries = vector ? next.svgs! : next.psds!
        const pending = this.pendingPsds.get(canvas.id)
        const staged = pending?.entry.name.endsWith('.' + ext) ? pending : undefined
        const folder = next.folders[canvas.id]
        const directory = await assetFolder(this.folder, next, canvas.id, true)
        const archived = this.frames.get(canvas.id)
        if (!prior && archived && archived.folder === folder && archived.signature === signature &&
          archived.entry.name.endsWith('.' + ext) && directory.restore) {
          await directory.restore(archived.entry.name, archived.token)
          this.frames.delete(canvas.id)
          entries[canvas.id] = archived.entry
          this.psdSignatures.set(canvas.id, signature)
          names.add(comparableName(archived.entry.name))
          continue
        }
        const sameFolder = previous?.folders[canvas.id] === folder
        const current = staged && staged.folder === folder ? staged.entry : sameFolder ? prior : undefined
        const name = chooseName(folder ? await namesIn(directory) : names, cleanName(canvas.name) || 'Холст', '.' + ext, current?.name)
        if (staged && staged.folder === folder && staged.signature === signature && staged.entry.name === name) {
          entries[canvas.id] = staged.entry
          continue
        }
        const unchanged = !staged && prior && this.psdSignatures.get(canvas.id) === signature
        if (unchanged && sameFolder && prior.name === name) {
          entries[canvas.id] = prior
          continue
        }
        const baseline = current?.name === name ? current : undefined
        let result: { entry: CanvasPsd; blob: Blob }
        if (unchanged) {
          const old = await assetFolder(this.folder, previous!, canvas.id)
          const blob = await (await old.getFileHandle(prior.name)).getFile()
          if (await codec.psdHash(await blob.arrayBuffer()) !== prior.hash) throw new Error(strings.psdChanged(name))
          result = { entry: { ...prior, name }, blob }
        } else if (vector) {
          const blob = writeSvg(canvas, layers)
          result = { entry: { name, hash: await codec.psdHash(await blob.arrayBuffer()), assets: {}, layers: {} }, blob }
        } else {
          result = await codec.writeCanvasPsd(name, canvas, layers, media, baseline ?? prior)
        }
        await writeFile(await directory.getFileHandle(name, { create: !baseline }), result.blob, ext + ':' + (baseline?.hash ?? ''))
        entries[canvas.id] = result.entry
        this.pendingPsds.set(canvas.id, { folder, signature, entry: result.entry })
      }
    }

    const previousFiles = new Map(previous?.files.map((entry) => [assetKey(entry.canvasId, entry.id), entry]))
    const written = new Set<string>()
    const occupied = new Map<string | null, Set<string>>()
    for (const { layer, ids } of assets) {
      for (const id of ids) {
        const key = assetKey(layer.canvasId, id)
        if (written.has(key)) continue
        written.add(key)
        const old = previousFiles.get(key)
        const blob = media.get(id)
        if (!blob) throw new Error(strings.layerSaveError(layer.name))
        const directory = await assetFolder(this.folder, next, layer.canvasId, true)
        const archived = this.removed.get(key)
        if (!old && archived && archived.folder === (layer.canvasId ? next.folders[layer.canvasId] : undefined) && directory.restore) {
          await directory.restore(archived.entry.name, archived.token)
          this.removed.delete(key)
          next.files.push(archived.entry)
          occupied.get(layer.canvasId)?.add(comparableName(archived.entry.name))
          continue
        }
        const sameFolder = layer.canvasId === null || previous?.folders[layer.canvasId] === next.folders[layer.canvasId]
        const base = cleanName(layer.name) || 'Медиа'
        const source = old?.name ?? (blob instanceof File ? blob.name : '')
        const ext = source.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? '.bin'
        const current = sameFolder ? old?.name : undefined
        if (old && current && (current === base + ext || current.replace(/ \(\d+\)(?=\.[^.]+$)/, '') === base + ext)) {
          next.files.push(old)
          continue
        }
        let taken = occupied.get(layer.canvasId)
        if (!taken) {
          taken = await namesIn(directory)
          occupied.set(layer.canvasId, taken)
        }
        const name = chooseName(taken, base, ext)
        const hash = await (await import('./canvasPsd')).psdHash(await blob.arrayBuffer())
        if (old?.hash && hash !== old.hash) throw new Error(strings.psdChanged(old.name))
        await writeFile(await directory.getFileHandle(name, { create: true }), blob)
        next.files.push({ id, canvasId: layer.canvasId, name, type: blob.type, hash })
      }
    }

    next.layers = doc.layers.filter(({ canvasId, kind }) => kind === 'audio' || !canvasId || !next.svgs?.[canvasId])
    const paths = new Set(next.files.map((file) => assetKey(file.canvasId, file.id)))
    const stored = {
      ...next,
      canvases: next.canvases.map((canvas) => ({ ...canvas, name: codec ? undefined : canvas.name })),
      layers: next.layers.map((layer) => ({
        ...layer,
        name: layer.sourcePath || (codec && layer.canvasId) || paths.has(assetKey(layer.canvasId, layer.mediaId ?? layer.id))
          ? undefined : layer.name,
      })),
    }
    const text = JSON.stringify(stored, null, 2) + '\n'
    const handle = await this.folder.getFileHandle(SCENE, { create: currentText === null })
    await writeFile(handle, text, currentText ?? '')
    this.scene = next
    const opening = this.needsSave
    this.needsSave = false
    this.text = text
    for (const [id, staged] of this.pendingPsds) this.psdSignatures.set(id, staged.signature)
    this.pendingPsds.clear()
    // Leave the legacy originals in place until the migrated PSDs have been verified.
    if (previous && previous.version === next.version) await this.cleanPreviousFiles(previous, next, opening)
  }

  private async cleanPreviousFiles(previous: Scene, next: Scene, opening: boolean) {
    const place = (scene: Scene, id: string | null) => assetFolderParts(scene, id).join('/')
    const path = (scene: Scene, entry: MediaEntry) => comparableName(place(scene, entry.canvasId) + '/' + entry.name)
    const retained = new Set(next.files.map((entry) => path(next, entry)))
    const active = new Set(next.files.map(({ canvasId, id }) => assetKey(canvasId, id)))
    const removed = new Set(previous.canvases.map(({ id }) => id))
    for (const canvas of next.canvases) removed.delete(canvas.id)
    for (const entry of previous.files) {
      if (opening && entry.canvasId && removed.has(entry.canvasId)) continue
      if (retained.has(path(previous, entry)) || (!entry.hash && !/ — [a-f0-9-]{36}\.[a-z0-9]+$/i.test(entry.name))) continue
      try {
        const directory = await assetFolder(this.folder, previous, entry.canvasId)
        const key = assetKey(entry.canvasId, entry.id)
        if (!opening && !active.has(key) && entry.hash && directory.stash) {
          const token = await directory.stash(entry.name, entry.hash)
          this.removed.set(key, { token, entry, folder: entry.canvasId ? previous.folders[entry.canvasId] : undefined })
        } else if (entry.hash && directory.removePsd) await directory.removePsd(entry.name, entry.hash)
        else {
          if (entry.hash) {
            const file = await (await directory.getFileHandle(entry.name)).getFile()
            if (await (await import('./canvasPsd')).psdHash(await file.arrayBuffer()) !== entry.hash) continue
          }
          await directory.removeEntry(entry.name)
        }
      } catch (error) {
        if (!isMissing(error)) throw error
      }
    }
    for (const [id, psd] of Object.entries({ ...previous.psds, ...previous.svgs })) {
      if (previous.canvases.find((canvas) => canvas.id === id)?.sourcePath) continue
      const current = next.psds?.[id] ?? next.svgs?.[id]
      if (!current && opening) continue
      if (current && current.name === psd.name && previous.folders[id] === next.folders[id]) continue
      const directory = await assetFolder(this.folder, previous, id)
      if (!current && directory.stash) {
        const token = await directory.stash(psd.name, psd.hash)
        this.frames.set(id, { token, entry: psd, folder: previous.folders[id], signature: this.psdSignatures.get(id) })
      } else if (directory.removePsd) {
        await directory.removePsd(psd.name, psd.hash)
      } else {
        const file = await (await directory.getFileHandle(psd.name)).getFile()
        const { psdHash } = await import('./canvasPsd')
        if (await psdHash(await file.arrayBuffer()) !== psd.hash) throw new Error(strings.psdChanged(psd.name))
        await directory.removeEntry(psd.name)
      }
    }
    const retainedFolders = new Set(Object.values(next.folders).map(comparableName))
    for (const name of Object.values(previous.folders)) {
      if (retainedFolders.has(comparableName(name))) continue
      try {
        const root = await this.folder.getDirectoryHandle(CANVASES)
        await root.removeEntry(name)
      } catch {
        // A non-empty directory may contain the user's own files.
      }
    }
  }
}

function folderSetting(database: string, next?: BoardDirectory | null): Promise<BoardDirectory | undefined> {
  const legacy = database === legacyFoldersDb
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1)
    request.onupgradeneeded = () => {
      if (legacy) request.transaction?.abort()
      else request.result.createObjectStore('settings')
    }
    request.onerror = () => {
      if (legacy && request.error?.name === 'AbortError') resolve(undefined)
      else reject(request.error)
    }
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('settings', next !== undefined ? 'readwrite' : 'readonly')
      const store = transaction.objectStore('settings')
      const entry = next === null ? store.delete('folder') : next ? store.put(next, 'folder') : store.get('folder')
      transaction.oncomplete = () => {
        db.close()
        resolve(next ?? entry.result)
      }
      transaction.onabort = () => {
        db.close()
        reject(transaction.error)
      }
    }
  })
}

export async function forgetFolder() {
  await forgetDesktop()
  await folderSetting(foldersDb, null)
  await folderSetting(legacyFoldersDb, null)
}

export async function rememberedFolder(next?: BoardDirectory, source?: string): Promise<BoardDirectory | undefined> {
  const desktop = await desktopRememberedFolder(next, source)
  if (desktop) return desktop

  const current = await folderSetting(foldersDb, next)
  if (current) return current

  const legacy = await folderSetting(legacyFoldersDb)
  if (legacy) await folderSetting(foldersDb, legacy).catch(() => undefined)
  return legacy
}
