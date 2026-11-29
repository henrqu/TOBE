// End-to-End Encryption (E2EE) using Web Crypto API (ECDH P-256 + AES-256-GCM)
// Private keys are stored strictly in IndexedDB (never localStorage).

const DB_NAME = 'tobe_keystore';
const STORE_NAME = 'keys';

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponível.'));
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Tempo limite excedido ao abrir armazenamento de chaves.'));
      }
    }, 2500);

    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(req.result);
        }
      };
      req.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(req.error);
        }
      };
      req.onblocked = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('IndexedDB bloqueado neste contexto.'));
        }
      };
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openKeyDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openKeyDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function ensureDeviceKeyPair(userId: string): Promise<{ publicKeyB64: string }> {
  const existing = await idbGet<{ privateJwk: JsonWebKey; publicKeyB64: string }>(`ecdh:${userId}`);
  if (existing?.publicKeyB64 && existing?.privateJwk) {
    return { publicKeyB64: existing.publicKeyB64 };
  }

  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey'],
  );

  const publicRaw = await crypto.subtle.exportKey('spki', pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKeyB64 = toBase64(publicRaw);

  await idbSet(`ecdh:${userId}`, { privateJwk, publicKeyB64 });
  return { publicKeyB64 };
}

async function deriveSharedAesKey(userId: string, peerPublicKeyB64: string): Promise<CryptoKey | null> {
  const stored = await idbGet<{ privateJwk: JsonWebKey }>(`ecdh:${userId}`);
  if (!stored?.privateJwk) return null;

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    stored.privateJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey'],
  );

  const peerBytes = fromBase64(peerPublicKeyB64);
  const peerKey = await crypto.subtle.importKey(
    'spki',
    peerBytes.buffer as ArrayBuffer,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  return crypto.subtle.deriveKey(
    { name: 'ECDH', public: peerKey },
    privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptForPeer(
  userId: string,
  peerPublicKeyB64: string,
  plaintext: string,
): Promise<string | null> {
  try {
    const aesKey = await deriveSharedAesKey(userId, peerPublicKeyB64);
    if (!aesKey) return null;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plaintext);
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
    return JSON.stringify({
      v: 1,
      iv: toBase64(iv.buffer),
      ct: toBase64(cipherBuf),
    });
  } catch {
    return null;
  }
}

export async function decryptFromPeer(
  userId: string,
  peerPublicKeyB64: string,
  envelopeJson: string,
): Promise<string | null> {
  try {
    const parsed = JSON.parse(envelopeJson) as { v?: number; iv?: string; ct?: string };
    if (parsed.v !== 1 || !parsed.iv || !parsed.ct) return null;
    const aesKey = await deriveSharedAesKey(userId, peerPublicKeyB64);
    if (!aesKey) return null;
    const iv = fromBase64(parsed.iv);
    const ct = fromBase64(parsed.ct);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer> },
      aesKey,
      ct.buffer as ArrayBuffer,
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    return null;
  }
}

export async function getKeyFingerprint(publicKeyB64: string): Promise<string> {
  const bytes = fromBase64(publicKeyB64);
  const digest = await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer);
  const hex = Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');
  return hex;
}
