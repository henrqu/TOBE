import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export function isValidSupabaseUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function createSafeAuthStorage() {
  const memoryFallback = new Map<string, string>();
  return {
    getItem: (key: string): string | null => {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          return window.localStorage.getItem(key);
        }
      } catch {
        // Fallback to in-memory storage if localStorage is blocked by browser/iframe privacy rules
      }
      return memoryFallback.get(key) ?? null;
    },
    setItem: (key: string, value: string): void => {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(key, value);
          return;
        }
      } catch {
        // Fallback to in-memory storage
      }
      memoryFallback.set(key, value);
    },
    removeItem: (key: string): void => {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.removeItem(key);
          return;
        }
      } catch {
        // Fallback to in-memory storage
      }
      memoryFallback.delete(key);
    },
  };
}

const rawSupabaseUrl = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim();
const rawSupabaseAnonKey = (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export let supabaseInitError: string | null = null;

export const supabaseConfigError: string | null = !rawSupabaseUrl || !rawSupabaseAnonKey
  ? 'Variáveis VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY não configuradas neste ambiente.'
  : !isValidSupabaseUrl(rawSupabaseUrl)
    ? 'A variável VITE_SUPABASE_URL é inválida. Deve começar por https:// (ex.: https://<projeto>.supabase.co).'
    : null;

export const isSupabaseConfigured = supabaseConfigError === null;

let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured || !rawSupabaseUrl || !rawSupabaseAnonKey) return null;
  if (!client) {
    try {
      client = createClient(rawSupabaseUrl, rawSupabaseAnonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          storage: createSafeAuthStorage(),
        },
      });
      supabaseInitError = null;
    } catch (err) {
      supabaseInitError =
        err instanceof Error
          ? err.message
          : 'Não foi possível inicializar o cliente Supabase.';
      return null;
    }
  }
  return client;
}
