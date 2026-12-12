export async function sha256(text) {
  const enc = new TextEncoder().encode(String(text));
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export function slugUser(name) {
  return String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || 'usuario';
}

export function makeDefaultUsers(points) {
  // returns users WITHOUT passwordHash (caller fills)
  const users = [
    { id: 'u_admin', username: 'admin', name: 'Administrador', role: 'admin', pointName: '', active: true },
    { id: 'u_puerta', username: 'puerta', name: 'Control Puerta', role: 'puerta', pointName: '', active: true },
  ];
  let n = 1;
  for (const p of points) {
    if (p.es_bodega) continue;
    users.push({
      id: 'u_pv_' + p.id,
      username: 'pv' + n,
      name: p.nombre,
      role: 'puntoventa',
      pointName: p.nombre,
      active: true,
    });
    n++;
  }
  // optional bodega user
  const bodega = points.find(p => p.es_bodega);
  if (bodega) {
    users.push({ id: 'u_bodega', username: 'bodega', name: 'Bodega Central', role: 'puntoventa', pointName: bodega.nombre, active: true });
  }
  return users;
}

export const DEFAULT_PASSWORDS = {
  admin: 'Admin123!',
  puerta: 'Puerta123!',
  puntoventa: 'Punto123!',
};

export function sanitizeUser(u) {
  if (!u) return null;
  const { passwordHash, ...rest } = u;
  return rest;
}
