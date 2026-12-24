import { strings } from './i18n'
import { isMediaFile } from './media'

type BrowserWriter = Pick<FileSystemWritableFileStream, 'write' | 'close' | 'abort'>

type FolderFile = {
  getFile(): Promise<File>
  readBuffer?(): Promise<ArrayBuffer>
} & (
  | { createWritable(options?: FileSystemCreateWritableOptions): Promise<BrowserWriter> }
  | { writeContents(content: Blob | string, expected?: string): Promise<void> }
)

export interface FolderDirectory {
  readonly name: string
  getFileHandle(name: string, options?: FileSystemGetFileOptions): Promise<FolderFile>
  getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions): Promise<FolderDirectory>
  removeEntry(name: string): Promise<void>
  names?(): Promise<string[]>
  stash?(name: string, hash: string): Promise<string>
  restore?(name: string, token: string): Promise<void>
  removePsd?(name: string, hash: string): Promise<void>
}

export const folderPermission = { mode: 'readwrite' } as const

export type LinkedSource = { file: File; sourcePath?: string }

export interface BoardDirectory extends FolderDirectory {
  link?(files: File[]): Promise<LinkedSource[]>
  renameLink?(path: string, name: string): Promise<string>
  readLink?(path: string): Promise<File>
  openLink?(path: string): Promise<void>
  approveDelete?(paths: string[]): Promise<void>
  stashLink?(path: string): Promise<string>
  restoreLink?(token: string): Promise<void>
  readonly path?: string
  readonly source?: string
  reveal?(): Promise<void>
  queryPermission(options: typeof folderPermission): Promise<PermissionState>
  requestPermission(options: typeof folderPermission): Promise<PermissionState>
}

type FolderGrant = { id: string; name: string; path?: string; source?: string }
type Reply<T> = { value: T } | { error: 'exists' | 'missing' | 'changed' | 'denied' | 'failed' }

type DesktopFolders = {
  choose(): Promise<Reply<FolderGrant | null>>
  recall(): Promise<Reply<FolderGrant | null>>
  forget(): Promise<Reply<void>>
  reveal(id: string): Promise<Reply<void>>
  drop(file: File): Promise<Reply<FolderGrant>>
  link(id: string, files: File[]): Promise<Reply<{ path: string; external: boolean }[]>>
  renameLink(id: string, path: string, name: string): Promise<Reply<string>>
  readLink(id: string, path: string): Promise<Reply<Uint8Array>>
  openLink(id: string, path: string): Promise<Reply<void>>
  list(id: string): Promise<Reply<string[]>>
  source(id: string, index: number): Promise<Reply<Uint8Array>>
  remember(id: string, source?: string): Promise<Reply<void>>
  directory(id: string, parts: string[], create: boolean): Promise<Reply<void>>
  names(id: string, parts: string[]): Promise<Reply<string[]>>
  read(id: string, parts: string[]): Promise<Reply<Uint8Array>>
  write(id: string, parts: string[], data: ArrayBuffer, expected?: string): Promise<Reply<void>>
  approveDelete(id: string, paths: string[]): Promise<Reply<void>>
  stashLink(id: string, path: string): Promise<Reply<string>>
  restoreLink(id: string, token: string): Promise<Reply<void>>
  stash(id: string, parts: string[], hash: string): Promise<Reply<string>>
  restore(id: string, parts: string[], token: string): Promise<Reply<void>>
  remove(id: string, parts: string[], hash?: string): Promise<Reply<void>>
}

function desktopFolders() {
  return (window as Window & { boardDesktopFolders?: DesktopFolders }).boardDesktopFolders
}

async function unwrap<T>(result: Promise<Reply<T>>, psd?: string): Promise<T> {
  const reply = await result
  if ('value' in reply) return reply.value
  switch (reply.error) {
    case 'exists': throw new Error(strings.nameTaken)
    case 'missing': throw new DOMException(strings.folderMissing, 'NotFoundError')
    case 'denied': throw new DOMException(strings.writeDenied, 'NotAllowedError')
    case 'changed': throw new Error(psd ? strings.psdChanged(psd) : strings.folderChanged)
    case 'failed': throw new Error(strings.folderAccessError)
  }
}

class DesktopDirectory implements BoardDirectory {
  readonly name: string
  readonly path?: string
  readonly source?: string

  constructor(
    private readonly api: DesktopFolders,
    private readonly grant: FolderGrant,
    private readonly parts: string[] = [],
  ) {
    this.name = parts.at(-1) ?? grant.name
    this.path = grant.path
    this.source = grant.source
  }

  async queryPermission(): Promise<PermissionState> { return 'granted' }
  async requestPermission(): Promise<PermissionState> { return 'granted' }

  async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
    const parts = [...this.parts, name]
    await unwrap(this.api.directory(this.grant.id, parts, options?.create === true))
    return new DesktopDirectory(this.api, this.grant, parts)
  }

  names() {
    return unwrap(this.api.names(this.grant.id, this.parts))
  }

  async getFileHandle(name: string): Promise<FolderFile> {
    const parts = [...this.parts, name]
    return {
      readBuffer: async () => {
        const bytes = await unwrap(this.api.read(this.grant.id, parts))
        if (bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength) return bytes.buffer
        return new Uint8Array(bytes).buffer
      },
      getFile: async () => {
        const bytes = await unwrap(this.api.read(this.grant.id, parts))
        return new File([new Uint8Array(bytes)], name)
      },
      writeContents: async (content, expected) => {
        const data = typeof content === 'string' ? new TextEncoder().encode(content).buffer : await content.arrayBuffer()
        await unwrap(this.api.write(this.grant.id, parts, data, expected), expected && /^(psd|svg):/.test(expected) ? name : undefined)
      },
    }
  }

  removeEntry(name: string) {
    return unwrap(this.api.remove(this.grant.id, [...this.parts, name]))
  }

  approveDelete(paths: string[]) {
    return unwrap(this.api.approveDelete(this.grant.id, paths))
  }

  stashLink(path: string) {
    return unwrap(this.api.stashLink(this.grant.id, path))
  }

  restoreLink(token: string) {
    return unwrap(this.api.restoreLink(this.grant.id, token))
  }

  stash(name: string, hash: string) {
    return unwrap(this.api.stash(this.grant.id, [...this.parts, name], hash), name)
  }

  restore(name: string, token: string) {
    return unwrap(this.api.restore(this.grant.id, [...this.parts, name], token), name)
  }

  removePsd(name: string, hash: string) {
    return unwrap(this.api.remove(this.grant.id, [...this.parts, name], hash), name)
  }

  async link(files: File[]) {
    const entries = await unwrap(this.api.link(this.grant.id, files))
    const result: LinkedSource[] = []
    for (const entry of entries) {
      result.push({ file: await this.readLink(entry.path), sourcePath: entry.external ? entry.path : undefined })
    }
    return result
  }

  renameLink(path: string, name: string) {
    return unwrap(this.api.renameLink(this.grant.id, path, name))
  }

  async readLink(path: string) {
    const bytes = await unwrap(this.api.readLink(this.grant.id, path))
    return new File([new Uint8Array(bytes)], path.split('/').at(-1)!, {
      type: /\.svg$/i.test(path) ? 'image/svg+xml' : '',
    })
  }

  openLink(path: string) {
    return unwrap(this.api.openLink(this.grant.id, path))
  }

  async files() {
    const names = await unwrap(this.api.list(this.grant.id))
    const files: File[] = []
    for (const [index, name] of names.entries()) {
      if (!isMediaFile({ name, type: '' })) continue
      const bytes = await unwrap(this.api.source(this.grant.id, index))
      files.push(new File([new Uint8Array(bytes)], name))
    }
    return files
  }

  reveal() {
    return unwrap(this.api.reveal(this.grant.id))
  }

  remember(source?: string) {
    return unwrap(this.api.remember(this.grant.id, source))
  }
}

export async function dropFolder(file: File, item?: DataTransferItem) {
  const desktop = desktopFolders()
  if (desktop?.drop) return new DesktopDirectory(desktop, await unwrap(desktop.drop(file)))
  const transfer = item as (DataTransferItem & { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> }) | undefined
  const handle = await transfer?.getAsFileSystemHandle?.()
  if (handle?.kind !== 'directory') return
  const folder = handle as unknown as BoardDirectory
  if (await folder.requestPermission(folderPermission) !== 'granted') throw new Error(strings.writeDenied)
  return folder
}

export async function folderFiles(folder: BoardDirectory) {
  if (folder instanceof DesktopDirectory) return folder.files()
  const files: File[] = []
  async function scan(directory: FileSystemDirectoryHandle) {
    const entries = directory as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> }
    for await (const entry of entries.values()) {
      if (entry.name.startsWith('.') || entry.name === 'Холсты' || entry.name === 'Вне холстов') continue
      if (entry.kind === 'directory') await scan(entry as FileSystemDirectoryHandle)
      else {
        const file = await (entry as FileSystemFileHandle).getFile()
        if (isMediaFile(file)) files.push(file)
      }
    }
  }
  await scan(folder as unknown as FileSystemDirectoryHandle)
  return files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

export function folderPicker() {
  const desktop = desktopFolders()
  if (desktop) {
    return async () => {
      const grant = await unwrap(desktop.choose())
      if (!grant) throw new DOMException('', 'AbortError')
      return new DesktopDirectory(desktop, grant)
    }
  }

  return (window as Window & {
    showDirectoryPicker?: (options: typeof folderPermission) => Promise<BoardDirectory>
  }).showDirectoryPicker?.bind(window)
}

export async function forgetDesktop() {
  const desktop = desktopFolders()
  if (desktop) await unwrap(desktop.forget())
}

export async function desktopRememberedFolder(next?: BoardDirectory, source?: string): Promise<BoardDirectory | undefined> {
  const desktop = desktopFolders()
  if (!desktop) return undefined
  if (next instanceof DesktopDirectory) {
    await next.remember(source)
    return next
  }
  if (next) return undefined
  const grant = await unwrap(desktop.recall())
  return grant ? new DesktopDirectory(desktop, grant) : undefined
}

export function isDesktop(folder: BoardDirectory) {
  return folder instanceof DesktopDirectory
}

export function prefersNativeFolder(folder: BoardDirectory) {
  return Boolean(desktopFolders()) && !isDesktop(folder)
}
