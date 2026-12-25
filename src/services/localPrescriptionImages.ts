/**
 * Zero-cost, privacy-first on-device storage for prescription images using IndexedDB.
 *
 * - Prescription images are scoped strictly by `${userId}::${analysisId}` so multiple
 *   accounts on the same browser never see each other's cached images.
 * - No images are uploaded to cloud storage or stored in Firestore.
 * - All operations fail gracefully (returning null / no-op) if IndexedDB is blocked
 *   or unavailable (e.g., strict private browsing or exceeded browser quota).
 */

const DB_NAME = 'medguard_local_images_v1';
const DB_VERSION = 1;
const STORE_NAME = 'prescriptions';
const MAX_BLOB_BYTES = 10 * 1024 * 1024; // 10 MB safety cap per cached image
const MAX_CACHED_PER_USER = 30;

interface StoredPrescriptionImage {
  key: string;
  userId: string;
  analysisId: string;
  blob: Blob;
  mimeType: string;
  size: number;
  createdAt: number;
}

const blobUrlCache = new Map<string, string>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function makeKey(userId: string, analysisId: string): string {
  return `${userId}::${analysisId}`;
}

function isIndexedDbSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbSupported()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('userId', 'userId', { unique: false });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function revokeUrlForKey(key: string): void {
  const existing = blobUrlCache.get(key);
  if (existing) {
    try {
      URL.revokeObjectURL(existing);
    } catch {
      // Ignore revoke errors
    }
    blobUrlCache.delete(key);
  }
}

export function revokeCachedLocalImageUrls(): void {
  for (const url of blobUrlCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
  }
  blobUrlCache.clear();
}

async function pruneOldestForUser(db: IDBDatabase, userId: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('userId');
      const req = index.getAll(IDBKeyRange.only(userId));

      req.onsuccess = () => {
        const items = (req.result as StoredPrescriptionImage[]) || [];
        if (items.length <= MAX_CACHED_PER_USER) {
          resolve();
          return;
        }
        items.sort((a, b) => a.createdAt - b.createdAt);
        const toRemove = items.slice(0, items.length - MAX_CACHED_PER_USER);
        for (const item of toRemove) {
          store.delete(item.key);
          revokeUrlForKey(item.key);
        }
        resolve();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveLocalPrescriptionImage(
  userId: string,
  analysisId: string,
  blob: Blob,
): Promise<boolean> {
  if (!userId || !analysisId || !blob || blob.size === 0 || blob.size > MAX_BLOB_BYTES) {
    return false;
  }
  if (blob.type && !blob.type.startsWith('image/')) {
    return false;
  }

  const db = await openDb();
  if (!db) return false;

  const key = makeKey(userId, analysisId);
  const record: StoredPrescriptionImage = {
    key,
    userId,
    analysisId,
    blob,
    mimeType: blob.type || 'image/jpeg',
    size: blob.size,
    createdAt: Date.now(),
  };

  const saved = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });

  if (saved) {
    revokeUrlForKey(key);
    try {
      blobUrlCache.set(key, URL.createObjectURL(blob));
    } catch {
      // Non-fatal
    }
    void pruneOldestForUser(db, userId);
  }

  return saved;
}

export async function getLocalPrescriptionImageUrl(
  userId: string,
  analysisId: string,
): Promise<string | null> {
  if (!userId || !analysisId) return null;
  const key = makeKey(userId, analysisId);

  const cached = blobUrlCache.get(key);
  if (cached) return cached;

  const db = await openDb();
  if (!db) return null;

  return new Promise<string | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);

      req.onsuccess = () => {
        const record = req.result as StoredPrescriptionImage | undefined;
        if (!record || !(record.blob instanceof Blob) || record.blob.size === 0) {
          resolve(null);
          return;
        }
        try {
          const url = URL.createObjectURL(record.blob);
          blobUrlCache.set(key, url);
          resolve(url);
        } catch {
          resolve(null);
        }
      };

      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteLocalPrescriptionImage(
  userId: string,
  analysisId: string,
): Promise<void> {
  if (!userId || !analysisId) return;
  const key = makeKey(userId, analysisId);
  revokeUrlForKey(key);

  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearUserLocalPrescriptionImages(userId: string): Promise<void> {
  if (!userId) return;

  // Revoke any cached blob URLs owned by this user immediately
  const prefix = `${userId}::`;
  for (const key of Array.from(blobUrlCache.keys())) {
    if (key.startsWith(prefix)) {
      revokeUrlForKey(key);
    }
  }

  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('userId');
      const req = index.getAllKeys(IDBKeyRange.only(userId));

      req.onsuccess = () => {
        const keys = req.result || [];
        for (const k of keys) {
          store.delete(k);
        }
        resolve();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
