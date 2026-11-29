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

const rawSupabaseUrl = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim();
const rawSupabaseAnonKey = (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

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
    client = createClient(rawSupabaseUrl, rawSupabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return client;
}
