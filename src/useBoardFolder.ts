import { strings } from './i18n'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { folderPermission, folderPicker, prefersNativeFolder, type BoardDirectory } from './folderAccess'
import { FolderProject, rememberedFolder } from './folderProject'
import { layerAssetIds, loadVideoBlobs } from './media'
import type { BoardDocument } from './types'

export type FolderSession = { project: FolderProject; media: Map<string, Blob> }

type Options = {
  session: RefObject<FolderSession | null>
  ready: boolean
  readDocument: () => BoardDocument
  onOpen: (doc: BoardDocument, media: Map<string, Blob>, viewKey: string) => void
}

export function useBoardFolder({ session, ready, readDocument, onOpen }: Options) {
  const [name, setName] = useState<string | null>(null)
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

  const save = useCallback((doc: BoardDocument, migrate = false) => {
    const current = session.current
    if (!current) return
    const media = new Map(current.media)
    dirty.current = true
    setSaving(true)
    setError(null)
    const task = queue.current.catch(() => undefined).then(() => current.project.save(doc, media, migrate))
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

  const open = useCallback(async (getFolder: () => Promise<BoardDirectory>) => {
    if (openingRef.current) return
    openingRef.current = true
    setOpening(true)
    try {
      const folder = await getFolder()
      await queue.current.catch(() => undefined)
      const project = new FolderProject(folder)
      const existing = await project.open()
      if (existing && dirty.current) {
        throw new Error(strings.unsavedBoard)
      }
      const doc = existing?.doc ?? readDocument()
      const current = session.current
      const media = existing?.media ?? (current
        ? new Map(current.media)
        : new Map(Object.entries(await loadVideoBlobs([...new Set(doc.layers.flatMap(layerAssetIds))]))))

      if (!existing) await project.save(doc, media)
      session.current = { project, media }
      dirty.current = false
      queue.current = Promise.resolve()
      onOpen(doc, media, project.viewKey)
      setName(folder.name)
      setCanMigrate(project.canMigrateToPsd)
      setRemembered(folder)
      setError(null)
      await rememberedFolder(folder)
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
    rememberedName: remembered?.name,
    opening,
    openingRef,
    afterSave,
    saving,
    error,
    save,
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
