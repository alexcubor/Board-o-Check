import { strings } from './i18n'

type BrowserWriter = Pick<FileSystemWritableFileStream, 'write' | 'close' | 'abort'>

type FolderFile = {
  getFile(): Promise<File>
} & (
  | { createWritable(options?: FileSystemCreateWritableOptions): Promise<BrowserWriter> }
  | { writeContents(content: Blob | string, expected?: string): Promise<void> }
)

export interface FolderDirectory {
  readonly name: string
  getFileHandle(name: string, options?: FileSystemGetFileOptions): Promise<FolderFile>
  getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions): Promise<FolderDirectory>
  removeEntry(name: string): Promise<void>
}

export const folderPermission = { mode: 'readwrite' } as const

export interface BoardDirectory extends FolderDirectory {
  readonly path?: string
  queryPermission(options: typeof folderPermission): Promise<PermissionState>
  requestPermission(options: typeof folderPermission): Promise<PermissionState>
}

type FolderGrant = { id: string; name: string; path?: string }
type Reply<T> = { value: T } | { error: 'missing' | 'changed' | 'denied' | 'failed' }

type DesktopFolders = {
  choose(): Promise<Reply<FolderGrant | null>>
  recall(): Promise<Reply<FolderGrant | null>>
  remember(id: string): Promise<Reply<void>>
  directory(id: string, parts: string[], create: boolean): Promise<Reply<void>>
  read(id: string, parts: string[]): Promise<Reply<Uint8Array>>
  write(id: string, parts: string[], data: ArrayBuffer, expected?: string): Promise<Reply<void>>
  remove(id: string, parts: string[]): Promise<Reply<void>>
}

function desktopFolders() {
  return (window as Window & { boardDesktopFolders?: DesktopFolders }).boardDesktopFolders
}

async function unwrap<T>(result: Promise<Reply<T>>): Promise<T> {
  const reply = await result
  if ('value' in reply) return reply.value
  switch (reply.error) {
    case 'missing': throw new DOMException(strings.folderMissing, 'NotFoundError')
    case 'denied': throw new DOMException(strings.writeDenied, 'NotAllowedError')
    case 'changed': throw new Error(strings.folderChanged)
    case 'failed': throw new Error(strings.folderAccessError)
  }
}

class DesktopDirectory implements BoardDirectory {
  readonly name: string
  readonly path?: string

  constructor(
    private readonly api: DesktopFolders,
    private readonly grant: FolderGrant,
    private readonly parts: string[] = [],
  ) {
    this.name = parts.at(-1) ?? grant.name
    this.path = grant.path
  }

  async queryPermission(): Promise<PermissionState> { return 'granted' }
  async requestPermission(): Promise<PermissionState> { return 'granted' }

  async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
    const parts = [...this.parts, name]
    await unwrap(this.api.directory(this.grant.id, parts, options?.create === true))
    return new DesktopDirectory(this.api, this.grant, parts)
  }

  async getFileHandle(name: string): Promise<FolderFile> {
    const parts = [...this.parts, name]
    return {
      getFile: async () => {
        const bytes = await unwrap(this.api.read(this.grant.id, parts))
        return new File([new Uint8Array(bytes)], name)
      },
      writeContents: async (content, expected) => {
        const data = typeof content === 'string' ? new TextEncoder().encode(content).buffer : await content.arrayBuffer()
        await unwrap(this.api.write(this.grant.id, parts, data, expected))
      },
    }
  }

  removeEntry(name: string) {
    return unwrap(this.api.remove(this.grant.id, [...this.parts, name]))
  }

  remember() {
    return unwrap(this.api.remember(this.grant.id))
  }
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

export async function desktopRememberedFolder(next?: BoardDirectory): Promise<BoardDirectory | undefined> {
  const desktop = desktopFolders()
  if (!desktop) return undefined
  if (next instanceof DesktopDirectory) {
    await next.remember()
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
