import { strings } from './i18n'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { dropFolder, folderFiles, folderPermission, folderPicker, prefersNativeFolder, type BoardDirectory } from './folderAccess'
import { FolderProject, forgetFolder, rememberedFolder } from './folderProject'
import { layerAssetIds, loadVideoBlobs, saveVideoBlob, trimImages } from './media'
import { saveCanvases, saveLayers } from './storage'
import { importBoard } from './importBoard'
import { LOCAL_VIEW_KEY } from './canvasView'
import type { BoardDocument } from './types'

export type FolderSession = {
  project: FolderProject
  media: Map<string, Blob>
  source?: string
  sourceId?: string
  archived: Map<string, string>
  saved: Set<string>
}

async function saveLocal(doc: BoardDocument, media: Map<string, Blob>, saved: Set<string>) {
  for (const [id, blob] of media) {
    if (saved.has(id)) continue
    await saveVideoBlob(id, blob)
    saved.add(id)
  }
  saveCanvases(doc.canvases)
  saveLayers(doc.layers)
}

type Options = {
  session: RefObject<FolderSession | null>
  ready: boolean
  readDocument: () => BoardDocument
  onOpen: (doc: BoardDocument, media: Map<string, Blob>, viewKey: string) => void
}

export function useBoardFolder({ session, ready, readDocument, onOpen }: Options) {
  const [name, setName] = useState<string | null>(null)
  const [filePath, setFilePath] = useState<string>()
  const [remembered, setRemembered] = useState<BoardDirectory>()
  const [opening, setOpening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [canMigrate, setCanMigrate] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const openingRef = useRef(false)
  const dirty = useRef(false)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const supported = Boolean(folderPicker())
  const afterSave = useCallback(() => queue.current.catch(() => undefined), [])

  const save = useCallback((doc: BoardDocument, migrate = false, files: string[] = [], restore = false) => {
    const current = session.current
    if (!current) return
    const media = new Map(current.media)
    dirty.current = true
    setSaving(true)
    setError(null)
    const task = queue.current.catch(() => undefined).then(async () => {
      const { folder } = current.project
      const moved: string[] = []
      const transfer = async (path: string, back: boolean) => {
        if (back) {
          const token = current.archived.get(path)
          if (token) {
            await folder.restoreLink!(token)
            current.archived.delete(path)
          }
        } else {
          current.archived.set(path, await folder.stashLink!(path))
        }
      }
      try {
        for (const path of files) {
          await transfer(path, restore)
          moved.push(path)
        }
      } catch (error) {
        for (const path of moved.reverse()) await transfer(path, !restore)
        throw error
      }
      if (current.source && doc.canvases.length <= 1 && doc.layers.every((layer) => layer.canvasId !== null && !layer.projectFile)) {
        await saveLocal(doc, media, current.saved)
        return
      }
      await current.project.save(doc, media, migrate)
      if (current.source) {
        await rememberedFolder(current.project.folder)
        current.source = undefined
        current.saved.clear()
        setFilePath(undefined)
        setName(current.project.folder.name)
      }
    })
    queue.current = task
    void task.then(
      () => {
        if (queue.current !== task) return
        dirty.current = false
        setCanMigrate(current.project.canMigrateToPsd)
        setSaving(false)
      },
      (failure: unknown) => {
        if (queue.current !== task) return
        setSaving(false)
        setError(failure instanceof Error ? failure.message : String(failure))
      },
    )
  }, [session])

  const close = useCallback(async () => {
    if (openingRef.current || !name) return
    openingRef.current = true
    setOpening(true)
    try {
      await queue.current
      await forgetFolder()
      const empty = { canvases: [], layers: [] }
      saveCanvases(empty.canvases)
      saveLayers(empty.layers)
      session.current = null
      setRemembered(undefined)
      setName(null)
      setFilePath(undefined)
      setCanMigrate(false)
      setError(null)
      onOpen(empty, new Map(), LOCAL_VIEW_KEY)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      openingRef.current = false
      setOpening(false)
    }
  }, [name, onOpen, session])

  const open = useCallback(async (getFolder: () => Promise<BoardDirectory | undefined>, dropped?: File[]) => {
    if (openingRef.current) return
    openingRef.current = true
    try {
      const folder = await getFolder()
      setOpening(true)
      await queue.current.catch(() => undefined)
      if (dirty.current) throw new Error(strings.unsavedBoard)
      const current = session.current
      const project = folder && new FolderProject(folder)
      const source = folder?.source && (!dropped || dropped.length === 1) ? folder.source : undefined
      const existing = source ? null : await project?.open()
      const imported = dropped && !existing
        ? await importBoard(folder && !folder.source ? await folderFiles(folder) : dropped)
        : undefined
      const original = existing?.doc ?? imported?.doc ?? readDocument()
      const media = existing?.media ?? imported?.media ?? (current
        ? new Map(current.media)
        : new Map(Object.entries(await loadVideoBlobs([...new Set(original.layers.flatMap(layerAssetIds))]))))
      const doc = imported ? original : await trimImages(original, media)
      const saved = new Set<string>()
      if (source || !folder) {
        if (imported || doc !== original) await saveLocal(doc, media, saved)
        else for (const id of media.keys()) saved.add(id)
      } else if (project && (!existing || project.needsLayout || doc !== original)) {
        await project.save(doc, media)
      }
      const path = source ? [folder?.path, source].join('/') : !folder ? dropped?.[0]?.name : undefined
      session.current = project ? { project, media, source, saved, archived: new Map(),
        sourceId: source ? (doc.layers.length === 1 ? doc.layers[0].id : doc.canvases[0]?.id) : undefined } : null
      dirty.current = false
      queue.current = Promise.resolve()
      onOpen(doc, media, path ? JSON.stringify(['file', path]) : project!.viewKey)
      setFilePath(path)
      setName(path ?? folder?.name ?? null)
      setCanMigrate(Boolean(project?.canMigrateToPsd))
      setRemembered(folder)
      setError(imported?.failed.length ? strings.importFailed + ' ' + imported.failed.join(', ') : null)
      if (folder) await rememberedFolder(folder, source)
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) {
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    } finally {
      openingRef.current = false
      setOpening(false)
    }
  }, [onOpen, readDocument, session])

  useEffect(() => {
    if (!ready || !supported) return
    let cancelled = false
    void (async () => {
      const folder = await rememberedFolder()
      if (!folder || cancelled) return
      setRemembered(folder)
      if (await folder.queryPermission(folderPermission) !== 'granted' || cancelled || session.current || openingRef.current) return
      await open(async () => folder)
    })().catch((failure: unknown) => {
      if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { cancelled = true }
  }, [open, ready, session, supported])

  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      if (!dirty.current) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [])

  return {
    supported,
    name,
    filePath,
    folderPath: name ? remembered?.path : undefined,
    rememberedName: remembered?.name,
    opening,
    openingRef,
    afterSave,
    saving,
    error,
    save,
    close,
    reveal: () => {
      void remembered?.reveal?.().catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
    },
    drop: (files: File[], item?: DataTransferItem) => {
      void open(() => dropFolder(files[0], item), files)
    },
    choose: () => {
      const pick = folderPicker()
      if (pick) void open(() => pick(folderPermission))
    },
    reconnect: () => {
      if (!remembered) return
      if (prefersNativeFolder(remembered)) {
        const pick = folderPicker()
        if (pick) void open(() => pick(folderPermission))
        return
      }
      void open(async () => {
        if (await remembered.requestPermission(folderPermission) !== 'granted') {
          throw new Error(strings.writeDenied)
        }
        return remembered
      })
    },
    canMigrate,
    migrate: () => save(readDocument(), true),
    retry: () => save(readDocument()),
  }
}
