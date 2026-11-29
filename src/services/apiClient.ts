// In-memory access token store (never persisted to localStorage for security)
let memoryAccessToken: string | null = null;

export function setAccessToken(token: string | null): void {
  memoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return memoryAccessToken;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryAccessToken) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    throw new ApiError(res.status, (data && data.error) || `Erro ${res.status}`);
  }

  return data as T;
}

const mediaCache = new Map<string, string>();

export async function fetchPrivateMediaUrl(apiUrl: string): Promise<string> {
  if (!apiUrl.startsWith('/api/media/')) return apiUrl;
  const cached = mediaCache.get(apiUrl);
  if (cached) return cached;

  const headers = new Headers();
  if (memoryAccessToken) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }

  const res = await fetch(apiUrl, { headers });
  if (!res.ok) {
    throw new Error('Falha ao carregar ficheiro privado');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  mediaCache.set(apiUrl, objectUrl);
  return objectUrl;
}
