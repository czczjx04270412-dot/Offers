export interface OriginalDocumentInfo {
  id: string
  name: string
  size: number
  type: string
  createdAt: string
}

export interface OriginalDocument extends OriginalDocumentInfo {
  file: File
}

function openArchive(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('xiaochengzi-original-resumes', 1)
    request.onupgradeneeded = () => {
      const documents = request.result.createObjectStore('originals', { keyPath: 'id' })
      documents.createIndex('createdAt', 'createdAt')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('原始简历暂时无法保存在浏览器，请检查存储权限后重试。'))
  })
}

export async function retainOriginalDocument(file: File, bytes: ArrayBuffer): Promise<OriginalDocumentInfo> {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const id = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('')
  const document: OriginalDocument = { id, file, name: file.name, size: file.size, type: file.type, createdAt: new Date().toISOString() }
  const database = await openArchive()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('originals', 'readwrite')
    const documents = transaction.objectStore('originals')
    const existing = documents.get(id)
    let retained = document
    existing.onsuccess = () => {
      if (existing.result) retained = existing.result as OriginalDocument
      else documents.add(document)
    }
    transaction.oncomplete = () => {
      database.close()
      const { file: _file, ...info } = retained
      resolve(info)
    }
    transaction.onabort = () => {
      database.close()
      reject(new Error('原始文件保存失败，请检查浏览器空间并重新上传。'))
    }
  })
}

export async function listOriginalDocuments(): Promise<OriginalDocumentInfo[]> {
  const database = await openArchive()
  return new Promise((resolve, reject) => {
    const documents: OriginalDocumentInfo[] = []
    const transaction = database.transaction('originals', 'readonly')
    const request = transaction.objectStore('originals').index('createdAt').openCursor(null, 'prev')
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor || documents.length >= 20) return
      const { file: _file, ...info } = cursor.value as OriginalDocument
      documents.push(info)
      cursor.continue()
    }
    transaction.oncomplete = () => { database.close(); resolve(documents) }
    transaction.onabort = () => { database.close(); reject(new Error('暂时无法读取已上传的原件。')) }
  })
}

export async function getOriginalDocument(id: string): Promise<OriginalDocument> {
  const database = await openArchive()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('originals', 'readonly')
    const request = transaction.objectStore('originals').get(id)
    transaction.oncomplete = () => {
      database.close()
      if (request.result) resolve(request.result as OriginalDocument)
      else reject(new Error('这份原始文件已不可用，请重新上传。'))
    }
    transaction.onabort = () => { database.close(); reject(new Error('原始文件读取失败，请重试。')) }
  })
}
