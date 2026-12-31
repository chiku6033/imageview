const DB_NAME = "daily-plan-db";
const DB_VERSION = 1;
const STORE_NAME = "plans";
const ACTIVE_KEY = "current";

export const TTL_MS = 24 * 60 * 60 * 1000;

export class StorageError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = "StorageError";
    this.code = code;
    this.cause = cause;
  }
}

let dbPromise = null;

function isQuotaError(error) {
  if (!error) return false;
  return (
    error.name === "QuotaExceededError" ||
    error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    error.code === 22 ||
    error.code === 1014
  );
}

export function isIndexedDBSupported() {
  try {
    return typeof window !== "undefined" && Boolean(window.indexedDB);
  } catch {
    return false;
  }
}

function openDB() {
  if (dbPromise) return dbPromise;

  if (!isIndexedDBSupported()) {
    return Promise.reject(
      new StorageError(
        "STORAGE_UNAVAILABLE",
        "Browser local storage (IndexedDB) is unavailable."
      )
    );
  }

  dbPromise = new Promise((resolve, reject) => {
    let request;
    try {
      request = window.indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      dbPromise = null;
      reject(
        new StorageError(
          "STORAGE_UNAVAILABLE",
          "Could not access browser local storage.",
          error
        )
      );
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(
        new StorageError(
          "STORAGE_UNAVAILABLE",
          "Could not open browser local storage.",
          request.error
        )
      );
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(
        new StorageError(
          "STORAGE_BLOCKED",
          "Local storage is temporarily blocked by another tab."
        )
      );
    };
  });

  return dbPromise;
}

export async function getPlan() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(ACTIVE_KEY);

    request.onsuccess = () => {
      resolve(request.result || null);
    };
    request.onerror = () => {
      reject(
        new StorageError(
          "STORAGE_ERROR",
          "Failed to read stored plan.",
          request.error
        )
      );
    };
  });
}

export async function savePlan(plan) {
  const db = await openDB();
  const record = {
    ...plan,
    id: ACTIVE_KEY,
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    let txError = null;

    const request = store.put(record);
    request.onerror = () => {
      txError = request.error;
    };

    tx.oncomplete = () => {
      resolve(record);
    };

    tx.onerror = () => {
      const err = txError || tx.error;
      if (isQuotaError(err)) {
        reject(
          new StorageError(
            "QUOTA_EXCEEDED",
            "Browser storage is full. Free some space or try a smaller image.",
            err
          )
        );
      } else {
        reject(
          new StorageError(
            "STORAGE_ERROR",
            "Failed to save photo in browser storage.",
            err
          )
        );
      }
    };

    tx.onabort = () => {
      const err = txError || tx.error;
      if (isQuotaError(err)) {
        reject(
          new StorageError(
            "QUOTA_EXCEEDED",
            "Browser storage is full. Free some space or try a smaller image.",
            err
          )
        );
      } else {
        reject(
          new StorageError(
            "STORAGE_ERROR",
            "Saving was interrupted. Please try again.",
            err
          )
        );
      }
    };
  });
}

export async function updatePlanRotation(rotation, now = Date.now()) {
  const db = await openDB();
  const normalized = ((rotation % 360) + 360) % 360;

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    let resultRecord = null;
    let expired = false;

    const getReq = store.get(ACTIVE_KEY);
    getReq.onsuccess = () => {
      const existing = getReq.result;
      if (!existing) {
        resultRecord = null;
        return;
      }
      if (typeof existing.expiresAt !== "number" || now >= existing.expiresAt) {
        store.delete(ACTIVE_KEY);
        expired = true;
        resultRecord = null;
        return;
      }
      const updated = { ...existing, rotation: normalized };
      store.put(updated);
      resultRecord = updated;
    };

    tx.oncomplete = () => {
      resolve({ record: resultRecord, expired });
    };

    tx.onerror = () => {
      reject(
        new StorageError(
          "STORAGE_ERROR",
          "Could not save rotation.",
          tx.error
        )
      );
    };
  });
}

export async function deletePlan() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.delete(ACTIVE_KEY);

    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(
        new StorageError(
          "STORAGE_ERROR",
          "Could not permanently delete photo.",
          tx.error
        )
      );
    };
  });
}

export async function getStoragePersistenceStatus() {
  try {
    if (navigator.storage && typeof navigator.storage.persisted === "function") {
      const supported = typeof navigator.storage.persist === "function";
      const persisted = await navigator.storage.persisted();
      return { supported, persisted };
    }
  } catch {
    // Ignore unsupported storage estimate APIs.
  }
  return { supported: false, persisted: false };
}

export async function requestStoragePersistence() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === "function") {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore browser rejections.
  }
  return false;
}
