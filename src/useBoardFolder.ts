import { strings } from './i18n'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { FolderProject, folderPermission, folderPicker, rememberedFolder, type BoardDirectory } from './folderProject'
import { loadVideoBlobs } from './media'
import type { BoardDocument } from './types'

export type FolderSession = { project: FolderProject; media: Map<string, Blob> }

type Options = {
  session: RefObject<FolderSession | null>
  ready: boolean
  readDocument: () => BoardDocument
  onOpen: (doc: BoardDocument, media: Map<string, Blob>) => void
}

export function useBoardFolder({ session, ready, readDocument, onOpen }: Options) {
  const [name, setName] = useState<string | null>(null)
  const [remembered, setRemembered] = useState<BoardDirectory>()
  const [opening, setOpening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const openingRef = useRef(false)
  const dirty = useRef(false)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const supported = Boolean(folderPicker())

  const save = useCallback((doc: BoardDocument) => {
    const current = session.current
    if (!current) return
    const media = new Map(current.media)
    dirty.current = true
    setSaving(true)
    setError(null)
    const task = queue.current.catch(() => undefined).then(() => current.project.save(doc, media))
    queue.current = task
    void task.then(
      () => {
        if (queue.current !== task) return
        dirty.current = false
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
        : new Map(Object.entries(await loadVideoBlobs([...new Set(doc.layers.map((layer) => layer.mediaId ?? layer.id))]))))

      if (!existing) await project.save(doc, media)
      session.current = { project, media }
      dirty.current = false
      queue.current = Promise.resolve()
      onOpen(doc, media)
      setName(folder.name)
      setRemembered(folder)
      setError(null)
      void rememberedFolder(folder).catch(() => undefined)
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
    })().catch(() => undefined)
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
    saving,
    error,
    save,
    choose: () => {
      const pick = folderPicker()
      if (pick) void open(() => pick(folderPermission))
    },
    reconnect: () => {
      if (!remembered) return
      void open(async () => {
        if (await remembered.requestPermission(folderPermission) !== 'granted') {
          throw new Error(strings.writeDenied)
        }
        return remembered
      })
    },
    retry: () => save(readDocument()),
  }
}
