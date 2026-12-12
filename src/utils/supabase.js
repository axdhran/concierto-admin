import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabase = createClient(url, key, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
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
