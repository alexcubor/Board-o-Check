import type { CanvasPsd } from './canvasPsd'
import { desktopRememberedFolder, type BoardDirectory, type FolderDirectory } from './folderAccess'
import { strings } from './i18n'
import { layerAssetIds } from './media'
import { readCanvas, readLayer } from './storage'
import type { BoardDocument, LayerItem } from './types'

const SCENE = 'board.json'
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
}

type Scene = BoardDocument & {
  format: typeof format
  version: 1 | 2
  boardId?: string
  revision: string
  folders: Record<string, string>
  files: MediaEntry[]
  psds?: Record<string, CanvasPsd>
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

  const canvases = value.canvases.map(readCanvas)
  const layers = value.layers.map(readLayer)
  const canvasIds = new Set(canvases.map((canvas) => canvas?.id))
  const layerIds = new Set(layers.map((layer) => layer?.id))
  if (
    canvases.some((canvas) => !canvas) || canvasIds.size !== canvases.length ||
    layers.some((layer) => !layer || (layer.canvasId !== null && !canvasIds.has(layer.canvasId))) ||
    layerIds.size !== layers.length ||
    value.canvases.some(({ id }) => !Object.hasOwn(value.folders!, id) || !isSegment(value.folders![id])) ||
    value.files.some((file) => !file || typeof file.id !== 'string' || typeof file.type !== 'string' ||
      !isSegment(file.name) || (file.canvasId !== null && !canvasIds.has(file.canvasId)))
  ) throw new Error(strings.folderTree)

  if (value.version === 2 && (!value.psds || value.canvases.some(({ id }) => {
    const psd = value.psds?.[id]
    return !psd || !isSegment(psd.name) || !psd.name.endsWith('.psd') ||
      !/^[a-f0-9]{64}$/.test(psd.hash) || !psd.assets || !psd.layers
  }))) throw new Error(strings.folderTree)

  const folders = Object.fromEntries(value.canvases.map(({ id }) => [id, value.folders![id]]))
  const boardId = typeof value.boardId === 'string' ? value.boardId : undefined
  return { ...value, format, boardId, folders, canvases: canvases as BoardDocument['canvases'], layers: layers as LayerItem[] } as Scene
}

function assetFolderParts(scene: Scene, canvasId: string | null) {
  return canvasId === null ? [BOARD] : [CANVASES, scene.folders[canvasId]]
}

async function assetFolder(folder: FolderDirectory, scene: Scene, canvasId: string | null, create = false) {
  for (const part of assetFolderParts(scene, canvasId)) folder = await folder.getDirectoryHandle(part, { create })
  return folder
}

function filename(blob: Blob, label: string) {
  const extension = blob instanceof File ? blob.name.match(/\.([a-z0-9]{1,8})$/i)?.[1] : undefined
  return (cleanName(label) || 'Медиа') + ' — ' + crypto.randomUUID() + '.' + (extension ?? 'bin')
}

async function writeFile(
  handle: Awaited<ReturnType<FolderDirectory['getFileHandle']>>,
  content: Blob | string,
  expected?: string,
) {
  if ('writeContents' in handle) return handle.writeContents(content, expected)
  const writer = await handle.createWritable({ mode: 'exclusive' } as FileSystemCreateWritableOptions)
  try {
    if (expected?.startsWith('psd:')) {
      const file = await handle.getFile()
      const current = file.size ? await (await import('./canvasPsd')).psdHash(await file.arrayBuffer()) : ''
      if (current !== expected.slice(4)) throw new Error(strings.folderChanged)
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

export class FolderProject {
  private scene: Scene | null = null
  private text: string | null = null
  private readonly psdSignatures = new Map<string, string>()
  private readonly pendingPsds = new Map<string, { folder: string; signature: string; entry: CanvasPsd }>()

  get canMigrateToPsd() { return this.scene?.version === 1 }

  constructor(readonly folder: BoardDirectory) {}

  get viewKey() {
    const scene = this.scene
    const id = this.folder.path || (scene?.boardId ?? scene?.canvases[0]?.id ?? scene?.layers[0]?.id ?? '')
    return JSON.stringify(['folder', this.folder.name, id])
  }

  layerFilePath(layer: LayerItem) {
    const scene = this.scene
    const file = scene?.files.find((entry) => entry.id === (layer.mediaId ?? layer.id) && entry.canvasId === layer.canvasId)
    if (!scene) return undefined
    const root = (this.folder.path ?? this.folder.name).replace(/\/$/, '')
    if (file) return [root, ...assetFolderParts(scene, file.canvasId), file.name].join('/')
    const psd = layer.canvasId && scene.psds?.[layer.canvasId]
    return psd && layer.canvasId ? [root, ...assetFolderParts(scene, layer.canvasId), psd.name].join('/') : undefined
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

    const { canvases, layers, files } = this.scene
    const entries = new Map(files.map((entry) => [assetKey(entry.canvasId, entry.id), entry]))
    const media = new Map<string, Blob>()
    const codec = this.scene.version === 2 ? await import('./canvasPsd') : undefined
    for (const layer of layers) {
      const embedded = codec && layer.canvasId !== null ? new Set(codec.psdLayerAssets(layer)) : undefined
      for (const id of layerAssetIds(layer)) {
        if (embedded?.has(id)) continue
        const entry = entries.get(assetKey(layer.canvasId, id))
        if (!entry) throw new Error(strings.missingEntry(layer.name))
        try {
          const directory = await assetFolder(this.folder, this.scene, entry.canvasId)
          const file = await (await directory.getFileHandle(entry.name)).getFile()
          if (!media.has(id)) media.set(id, new File([await file.arrayBuffer()], entry.name, { type: entry.type || file.type }))
        } catch (error) {
          if (isMissing(error)) throw new Error(strings.missingLayerFile(layer.name))
          throw error
        }
      }
    }

    if (!codec) return { doc: { canvases, layers }, media }
    const reopenedCanvases = []
    const stacks = new Map<string, LayerItem[]>()
    for (const canvas of canvases) {
      const entry = this.scene.psds![canvas.id]
      const directory = await assetFolder(this.folder, this.scene, canvas.id)
      const file = await (await directory.getFileHandle(entry.name)).getFile()
      const result = await codec.readCanvasPsd(await file.arrayBuffer(), entry, canvas,
        layers.filter((layer) => layer.canvasId === canvas.id), media)
      reopenedCanvases.push(result.canvas)
      stacks.set(canvas.id, result.layers)
      this.scene.psds![canvas.id] = result.entry
      if (result.entry === entry) this.psdSignatures.set(canvas.id, codec.psdSignature(canvas, result.layers))
    }
    const reopenedLayers = layers.flatMap((layer) => {
      if (layer.canvasId === null) return [layer]
      const next = stacks.get(layer.canvasId)?.shift()
      return next ? [next] : []
    })
    for (const stack of stacks.values()) reopenedLayers.push(...stack)
    return { doc: { canvases: reopenedCanvases, layers: reopenedLayers }, media }
  }

  async save(doc: BoardDocument, media: Map<string, Blob>, migrateToPsd = false) {
    const currentText = await sceneText(this.folder)
    if (currentText !== this.text) throw new Error(strings.folderChanged)
    const previous = this.scene
    const boardId = previous?.boardId ?? previous?.canvases[0]?.id ?? previous?.layers[0]?.id
      ?? (previous ? '' : crypto.randomUUID())
    const usePsd = migrateToPsd || !previous || previous.version === 2
    const codec = usePsd ? await import('./canvasPsd') : undefined
    const next: Scene = { format, version: usePsd ? 2 : 1, boardId, revision: crypto.randomUUID(),
      ...doc, folders: {}, files: [], psds: usePsd ? Object.create(null) : undefined }
    const names = new Set<string>()
    for (const canvas of doc.canvases) {
      const base = (cleanName(canvas.name) || 'Холст') + ' — ' + (cleanName(canvas.id).slice(0, 8) || 'холст')
      let name = usePsd ? previous?.folders[canvas.id] ?? base : base
      for (let suffix = 2; names.has(comparableName(name)); suffix += 1) name = base + ' (' + suffix + ')'
      names.add(comparableName(name))
      Object.defineProperty(next.folders, canvas.id, { value: name, enumerable: true })
      await assetFolder(this.folder, next, canvas.id, true)
    }

    if (codec) {
      for (const canvas of doc.canvases) {
        const layers = doc.layers.filter((layer) => layer.canvasId === canvas.id)
        const signature = codec.psdSignature(canvas, layers)
        const prior = previous?.psds?.[canvas.id]
        const staged = this.pendingPsds.get(canvas.id)
        const folder = next.folders[canvas.id]
        if (staged?.folder === folder && staged.signature === signature) {
          next.psds![canvas.id] = staged.entry
          continue
        }
        if (!staged && prior && this.psdSignatures.get(canvas.id) === signature) {
          next.psds![canvas.id] = prior
          continue
        }
        const baseline = staged?.folder === folder ? staged.entry : prior
        const name = baseline?.name ?? `${cleanName(canvas.name) || 'Canvas'} — ${crypto.randomUUID()}.psd`
        const result = await codec.writeCanvasPsd(name, canvas, layers, media, baseline)
        const directory = await assetFolder(this.folder, next, canvas.id)
        await writeFile(await directory.getFileHandle(name, { create: !baseline }), result.blob, 'psd:' + (baseline?.hash ?? ''))
        next.psds![canvas.id] = result.entry
        this.pendingPsds.set(canvas.id, { folder, signature, entry: result.entry })
      }
    }

    const previousFiles = new Map(previous?.files.map((entry) => [assetKey(entry.canvasId, entry.id), entry]))
    const written = new Set<string>()
    for (const layer of doc.layers) {
      const embedded = codec && layer.canvasId !== null ? new Set(codec.psdLayerAssets(layer)) : undefined
      for (const id of layerAssetIds(layer)) {
        if (embedded?.has(id)) continue
        const key = assetKey(layer.canvasId, id)
        if (written.has(key)) continue
        written.add(key)
        const old = previousFiles.get(key)
        if (old && (layer.canvasId === null || previous?.folders[layer.canvasId] === next.folders[layer.canvasId])) {
          next.files.push(old)
          continue
        }
        const blob = media.get(id)
        if (!blob) throw new Error(strings.layerSaveError(layer.name))
        const directory = await assetFolder(this.folder, next, layer.canvasId, true)
        const name = filename(blob, layer.name)
        await writeFile(await directory.getFileHandle(name, { create: true }), blob)
        next.files.push({ id, canvasId: layer.canvasId, name, type: blob.type })
      }
    }

    const text = JSON.stringify(next, null, 2) + '\n'
    const handle = await this.folder.getFileHandle(SCENE, { create: currentText === null })
    await writeFile(handle, text, currentText ?? '')
    this.scene = next
    this.text = text
    for (const [id, staged] of this.pendingPsds) this.psdSignatures.set(id, staged.signature)
    this.pendingPsds.clear()
    // Leave the legacy originals in place until the migrated PSDs have been verified.
    if (previous && previous.version === next.version) await this.cleanPreviousFiles(previous, next)
  }

  private async cleanPreviousFiles(previous: Scene, next: Scene) {
    const place = (scene: Scene, id: string | null) => id === null ? BOARD : CANVASES + '/' + scene.folders[id]
    const path = (scene: Scene, entry: MediaEntry) => comparableName(place(scene, entry.canvasId) + '/' + entry.name)
    const retained = new Set(next.files.map((entry) => path(next, entry)))
    for (const entry of previous.files) {
      if (retained.has(path(previous, entry)) || !/ — [a-f0-9-]{36}\.[a-z0-9]+$/i.test(entry.name)) continue
      try {
        const directory = await assetFolder(this.folder, previous, entry.canvasId)
        await directory.removeEntry(entry.name)
      } catch {
        // The new scene is already safely published.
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

function folderSetting(database: string, next?: BoardDirectory): Promise<BoardDirectory | undefined> {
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
      const transaction = db.transaction('settings', next ? 'readwrite' : 'readonly')
      const store = transaction.objectStore('settings')
      const entry = next ? store.put(next, 'folder') : store.get('folder')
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

export async function rememberedFolder(next?: BoardDirectory): Promise<BoardDirectory | undefined> {
  const desktop = await desktopRememberedFolder(next)
  if (desktop) return desktop

  const current = await folderSetting(foldersDb, next)
  if (current) return current

  const legacy = await folderSetting(legacyFoldersDb)
  if (legacy) await folderSetting(foldersDb, legacy).catch(() => undefined)
  return legacy
}
