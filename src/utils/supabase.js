import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

const TAB_KEY = 'concert_admin_tab_id';
const navType =
  (typeof performance !== 'undefined' && performance.getEntriesByType?.('navigation')?.[0]?.type) ||
  'navigate';

const tabId =
  (typeof crypto !== 'undefined' && crypto.randomUUID?.()) ||
  `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * La sesión se guarda en sessionStorage (por pestaña), no en localStorage.
 * Así, al abrir el enlace en otra pestaña o navegador se pide login de nuevo.
 * Si una pestaña se duplica y copia el sessionStorage, detectamos el cambio de id
 * y cerramos la sesión heredada. Los recargos (F5) conservan la sesión.
 */
export async function enforceSingleTabSession() {
  try {
    const stored = sessionStorage.getItem(TAB_KEY);
    if (stored && stored !== tabId && navType !== 'reload') {
      sessionStorage.removeItem(TAB_KEY);
      await supabase.auth.signOut().catch(() => {});
      return false;
    }
    sessionStorage.setItem(TAB_KEY, tabId);
  } catch {
    // Si sessionStorage no está disponible, Supabase igual usa memoria.
  }
  return true;
}

export const supabase = createClient(url, key, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storage: typeof window !== 'undefined' ? window.sessionStorage : undefined,
  },
});

export const AUTH_EMAIL_DOMAIN = import.meta.env.VITE_AUTH_EMAIL_DOMAIN || 'entradas.local';

export function usernameToEmail(usernameOrEmail) {
  const v = String(usernameOrEmail || '').trim().toLowerCase();
  if (!v) return '';
  if (v.includes('@')) return v;
  return `${v}@${AUTH_EMAIL_DOMAIN}`;
}

export function emailToUsername(email) {
  const v = String(email || '').trim().toLowerCase();
  if (!v) return '';
  if (v.endsWith(`@${AUTH_EMAIL_DOMAIN}`)) return v.slice(0, -(`@${AUTH_EMAIL_DOMAIN}`.length));
  return v;
}
