const STORE = 'frames'
const DAY = 24 * 60 * 60 * 1000

let database: Promise<IDBDatabase> | undefined
const session = Date.now() + ':' + crypto.randomUUID()

function open() {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('board-frame-cache', 1)
      request.onupgradeneeded = () => request.result.createObjectStore(STORE)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        db.transaction(STORE, 'readwrite').objectStore(STORE)
          .delete(IDBKeyRange.upperBound([String(Date.now() - DAY)], true))
        window.addEventListener('pagehide', (event) => {
          if (!event.persisted) db.transaction(STORE, 'readwrite').objectStore(STORE)
            .delete(IDBKeyRange.bound([session], [session, []]))
        })
        resolve(db)
      }
    })
  }
  return database
}

async function transaction<T>(mode: IDBTransactionMode, update: (store: IDBObjectStore) => T) {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const result = update(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(tx.error)
  })
}

export function frameArchive() {
  const id = crypto.randomUUID()
  let used = false
  return {
    async read(indices: number[]) {
      const requests = await transaction('readonly', (store) => indices.map((index) => store.get([session, id, index])))
      return requests.map(({ result }): Blob => {
        if (!(result instanceof Blob)) throw new Error('Missing archived canvas frame')
        return result
      })
    },
    write(frames: [number, Blob][]) {
      used = true
      return transaction('readwrite', (store) => {
        for (const [index, blob] of frames) store.put(blob, [session, id, index])
      })
    },
    dispose() {
      if (!used) return
      void transaction('readwrite', (store) => {
        store.delete(IDBKeyRange.bound([session, id], [session, id, []]))
      }).catch((error) => console.warn('Could not clear canvas frame cache', error))
    },
  }
}
