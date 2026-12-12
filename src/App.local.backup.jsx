import React, { useEffect, useMemo, useState } from 'react';
import seed from './data/seed.json';
import {
  ESTADOS_VENTA,
  ESTADOS_ACCESO,
  computeRanges,
  computePointStats,
  computeGeneralSummary,
  assignLotes,
  totalAsignado,
  formatMoney,
  nowLocalISO,
  todayISO,
  uid,
  sumBy,
  groupSum,
} from './utils/logic.js';
import { sha256, makeDefaultUsers, DEFAULT_PASSWORDS, sanitizeUser } from './utils/auth.js';

const STORAGE_KEY = 'concert-admin-v1';
const SESSION_KEY = 'concert-admin-session-v1';

function deepClone(x) { return JSON.parse(JSON.stringify(x)); }

function normalizeData(parsed) {
  const base = buildFromSeedBase();
  if (!parsed || typeof parsed !== 'object') return base;
  return {
    config: { ...base.config, ...(parsed.config || {}) },
    points: Array.isArray(parsed.points) ? parsed.points : base.points,
    tickets: Array.isArray(parsed.tickets) ? parsed.tickets : base.tickets,
    ingresos: Array.isArray(parsed.ingresos) ? parsed.ingresos : [],
    egresos: Array.isArray(parsed.egresos) ? parsed.egresos : [],
    users: Array.isArray(parsed.users) && parsed.users.length ? parsed.users : base.users,
  };
}

function loadInitial() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.config && Array.isArray(parsed.points) && Array.isArray(parsed.tickets)) {
        return normalizeData(parsed);
      }
    }
  } catch (e) {
    console.warn('No se pudo leer localStorage, usando seed.', e);
  }
  return null; // will be built async (needs password hashing)
}

function buildFromSeedBase() {
  const config = deepClone(seed.config);
  const points = deepClone(seed.points);
  let tickets = deepClone(seed.tickets);
  const ranged = computeRanges(points);
  tickets = assignLotes(ranged, tickets, { preserveManual: true });
  tickets = deepClone(seed.tickets);
  const ranged2 = computeRanges(points);
  tickets = assignLotes(ranged2, tickets, { preserveManual: true });
  const seedByFolio = new Map(seed.tickets.map(t => [t.folio, t]));
  tickets = tickets.map(t => {
    const s = seedByFolio.get(t.folio);
    if (!s) return t;
    const seedEstado = s.estado_venta;
    const isManual = seedEstado === 'Vendido' || seedEstado === 'Anulado';
    return {
      ...t,
      estado_venta: isManual ? seedEstado : t.estado_venta,
      estado_acceso: s.estado_acceso || t.estado_acceso,
      hora_escaneo: s.hora_escaneo ?? t.hora_escaneo,
      dispositivo_puerta: s.dispositivo_puerta ?? t.dispositivo_puerta,
      token_qr: s.token_qr || t.token_qr,
      localidad: config.localidad,
      precio_unitario: config.precio,
    };
  });
  return { config, points, tickets, ingresos: [], egresos: [], users: [] };
}

async function buildFromSeedWithUsers() {
  const base = buildFromSeedBase();
  base.users = await buildDefaultUsersWithPasswords(base.points);
  return base;
}

async function buildDefaultUsersWithPasswords(points) {
  const baseUsers = makeDefaultUsers(points);
  const out = [];
  for (const u of baseUsers) {
    const plain = u.role === 'admin' ? DEFAULT_PASSWORDS.admin : u.role === 'puerta' ? DEFAULT_PASSWORDS.puerta : DEFAULT_PASSWORDS.puntoventa;
    out.push({ ...u, passwordHash: await sha256(plain), mustChangePassword: false });
  }
  return out;
}

async function ensureUsers(data) {
  if (Array.isArray(data.users) && data.users.length > 0) {
    // ensure users have pointName in sync? keep as-is
    return data;
  }
  const users = await buildDefaultUsersWithPasswords(data.points);
  return { ...data, users };
}

function download(filename, content, type = 'application/json') {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function toCSV(rows, headers) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    if (/["\n,]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  };
  const lines = [headers.map(esc).join(',')];
  for (const row of rows) lines.push(headers.map(h => esc(row[h])).join(','));
  return lines.join('\n');
}

function loadSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch { return null; }
}
function saveSession(user) {
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(user)); } catch {}
}
function clearSession() {
  try { sessionStorage.removeItem(SESSION_KEY); } catch {}
}

function roleLabel(role) {
  if (role === 'admin') return 'Administrador';
  if (role === 'puntoventa') return 'Punto de Venta';
  if (role === 'puerta') return 'Control Puerta';
  return role;
}

function defaultTabForRole(role) {
  if (role === 'admin') return 'resumen';
  if (role === 'puntoventa') return 'pos';
  if (role === 'puerta') return 'acceso';
  return 'resumen';
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [data, setData] = useState(null);
  const [session, setSession] = useState(() => loadSession());
  const [tab, setTab] = useState(() => defaultTabForRole(loadSession()?.role));
  const [loginForm, setLoginForm] = useState({ username: '', password: '' });
  const [loginError, setLoginError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [filter, setFilter] = useState({ q: '', lote: '', estadoVenta: '', estadoAcceso: '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [scanQ, setScanQ] = useState('');
  const [scanMsg, setScanMsg] = useState(null);
  const [posQ, setPosQ] = useState('');
  const [posFilter, setPosFilter] = useState('todos');

  useEffect(() => {
    let mounted = true;
    (async () => {
      const loaded = loadInitial();
      let next;
      if (loaded) {
        next = await ensureUsers(normalizeData(loaded));
      } else {
        next = await buildFromSeedWithUsers();
      }
      if (!mounted) return;
      setData(next);
      setBooting(false);
    })();
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!data) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (e) { console.warn('No se pudo guardar en localStorage', e); }
  }, [data]);

  useEffect(() => {
    if (session) saveSession(session); else clearSession();
  }, [session]);

  // sync session with latest user record
  useEffect(() => {
    if (!data || !session) return;
    const fresh = (data.users||[]).find(u => u.id === session.id);
    if (!fresh) return;
    if (fresh.active === false) { setSession(sanitizeUser(fresh)); return; }
    const s = sanitizeUser(fresh);
    if (s.username !== session.username || s.role !== session.role || s.pointName !== session.pointName || s.name !== session.name) {
      setSession(s);
    }
  }, [data]);

  // derived hooks must be called unconditionally; guard inside
  const config = data?.config || {};
  const points = data?.points || [];
  const tickets = data?.tickets || [];
  const ingresos = data?.ingresos || [];
  const egresos = data?.egresos || [];
  const users = data?.users || [];

  const pointsWithRanges = useMemo(() => computeRanges(points), [points]);
  const pointStats = useMemo(() => computePointStats(pointsWithRanges, tickets, Number(config.precio) || 0), [pointsWithRanges, tickets, config.precio]);
  const summary = useMemo(() => computeGeneralSummary(tickets, Number(config.precio) || 0, config.localidad), [tickets, config.precio, config.localidad]);
  const total = useMemo(() => totalAsignado(points), [points]);
  const totalOk = total === 4000;
  const catalogo = pointsWithRanges.map(p => p.nombre);

  const totalIngresosManuales = useMemo(() => sumBy(ingresos, 'monto'), [ingresos]);
  const totalEgresos = useMemo(() => sumBy(egresos, 'monto'), [egresos]);
  const ingresoBoletos = summary.recaudacionReal || 0;
  const totalIngresos = ingresoBoletos + totalIngresosManuales;
  const saldoCaja = totalIngresos - totalEgresos;
  const ingresosPorCategoria = useMemo(() => groupSum(ingresos, 'categoria', 'monto'), [ingresos]);
  const egresosPorCategoria = useMemo(() => groupSum(egresos, 'categoria', 'monto'), [egresos]);

  const myPointName = session?.role === 'puntoventa' ? session.pointName : '';
  const myTickets = useMemo(() => tickets.filter(t => t.lote_punto_venta === myPointName), [tickets, myPointName]);
  const myStats = useMemo(() => {
    const list = myTickets;
    const vendidos = list.filter(t => t.estado_venta === 'Vendido').length;
    const anulados = list.filter(t => t.estado_venta === 'Anulado').length;
    const pendientes = list.filter(t => t.estado_venta === 'Asignado' || t.estado_venta === 'En_Bodega').length;
    const precio = Number(config.precio) || 0;
    return { total: list.length, vendidos, anulados, pendientes, montoVendido: vendidos * precio };
  }, [myTickets, config.precio]);

  const filteredTickets = useMemo(() => {
    const q = filter.q.trim().toLowerCase();
    return tickets.filter(t => {
      if (q) {
        const hay = `${t.folio} ${t.token_qr} ${t.lote_punto_venta}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filter.lote && t.lote_punto_venta !== filter.lote) return false;
      if (filter.estadoVenta && t.estado_venta !== filter.estadoVenta) return false;
      if (filter.estadoAcceso && t.estado_acceso !== filter.estadoAcceso) return false;
      return true;
    });
  }, [tickets, filter]);

  const totalPages = Math.max(1, Math.ceil(filteredTickets.length / pageSize));
  const pageSafe = Math.min(page, totalPages);
  const pageItems = filteredTickets.slice((pageSafe - 1) * pageSize, pageSafe * pageSize);
  useEffect(() => { setPage(1); }, [filter.q, filter.lote, filter.estadoVenta, filter.estadoAcceso, pageSize]);

  const filteredMyTickets = useMemo(() => {
    const q = posQ.trim().toLowerCase();
    return myTickets.filter(t => {
      if (q && !`${t.folio} ${t.token_qr}`.toLowerCase().includes(q)) return false;
      if (posFilter === 'pendientes') return t.estado_venta === 'Asignado' || t.estado_venta === 'En_Bodega';
      if (posFilter === 'vendidos') return t.estado_venta === 'Vendido';
      if (posFilter === 'anulados') return t.estado_venta === 'Anulado';
      return true;
    });
  }, [myTickets, posQ, posFilter]);

  async function handleLogin(e) {
    e.preventDefault();
    setLoginError('');
    setLoginBusy(true);
    try {
      const username = loginForm.username.trim().toLowerCase();
      const pass = loginForm.password;
      const hash = await sha256(pass);
      const user = (data?.users || []).find(u => u.username.toLowerCase() === username && u.active !== false);
      if (!user || user.passwordHash !== hash) {
        setLoginError('Usuario o contraseÃ±a incorrectos.');
        return;
      }
      const sess = sanitizeUser(user);
      setSession(sess);
      setTab(defaultTabForRole(sess.role));
      setLoginForm({ username: '', password: '' });
    } finally {
      setLoginBusy(false);
    }
  }

  function logout() {
    clearSession();
    setSession(null);
    setTab('resumen');
    setScanMsg(null);
    setScanQ('');
  }

  function updateConfig(field, value) {
    setData(prev => {
      const next = { ...prev, config: { ...prev.config, [field]: value } };
      if (field === 'precio' || field === 'localidad') {
        const precio = field === 'precio' ? Number(value) || 0 : Number(next.config.precio) || 0;
        const localidad = field === 'localidad' ? value : next.config.localidad;
        next.tickets = next.tickets.map(t => ({ ...t, precio_unitario: precio, localidad }));
        next.config.precio = precio;
        next.config.localidad = localidad;
      }
      return next;
    });
  }

  function updatePoint(index, field, value) {
    setData(prev => {
      const newPoints = prev.points.map((p, i) => i === index ? { ...p, [field]: field === 'cantidad_asignada' ? (value === '' ? '' : Number(value)) : value } : p);
      const ranged = computeRanges(newPoints.map(p => ({ ...p, cantidad_asignada: Number(p.cantidad_asignada) || 0 })));
      const newTickets = assignLotes(ranged, prev.tickets, { preserveManual: true });
      // keep user pointName in sync when point name changes
      const oldName = prev.points[index]?.nombre;
      const newName = newPoints[index]?.nombre;
      let newUsers = prev.users || [];
      if (oldName && newName && oldName !== newName) {
        newUsers = newUsers.map(u => u.pointName === oldName ? { ...u, pointName: newName, name: u.role === 'puntoventa' && u.name === oldName ? newName : u.name } : u);
      }
      return { ...prev, points: newPoints, tickets: newTickets, users: newUsers };
    });
  }

  function addPoint() {
    setData(prev => {
      const nextId = prev.points.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1;
      const nombre = `Punto de venta ${nextId}`;
      const newPoints = [...prev.points, { id: nextId, nombre, cantidad_asignada: 0, es_bodega: false, orden: prev.points.length + 1 }];
      return { ...prev, points: newPoints };
    });
  }

  function removePoint(index) {
    setData(prev => {
      const p = prev.points[index];
      if (!p) return prev;
      if (p.es_bodega) { alert('No se puede eliminar Bodega_Central.'); return prev; }
      const ticketsInPoint = prev.tickets.filter(t => t.lote_punto_venta === p.nombre && (t.estado_venta === 'Vendido' || t.estado_venta === 'Anulado')).length;
      if (ticketsInPoint > 0) {
        if (!confirm(`Este punto tiene ${ticketsInPoint} boletos vendidos/anulados. Si lo eliminas, sus boletos no vendidos se reasignarÃ¡n segÃºn la nueva distribuciÃ³n. Â¿Continuar?`)) return prev;
      }
      const newPoints = prev.points.filter((_, i) => i !== index);
      const ranged = computeRanges(newPoints.map(x => ({ ...x, cantidad_asignada: Number(x.cantidad_asignada) || 0 })));
      const newTickets = assignLotes(ranged, prev.tickets, { preserveManual: true });
      // disable linked users
      const newUsers = (prev.users || []).map(u => u.pointName === p.nombre ? { ...u, active: false, pointName: u.pointName + ' (eliminado)' } : u);
      return { ...prev, points: newPoints, tickets: newTickets, users: newUsers };
    });
  }

  function updateTicket(folio, field, value) {
    setData(prev => {
      const newTickets = prev.tickets.map(t => {
        if (t.folio !== folio) return t;
        const next = { ...t, [field]: value };
        if (field === 'estado_acceso' && value === 'Ingresado' && !next.hora_escaneo) {
          next.hora_escaneo = nowLocalISO();
        }
        return next;
      });
      return { ...prev, tickets: newTickets };
    });
  }

  function markSoldByPOS(folio) {
    if (!session || session.role !== 'puntoventa') return;
    setData(prev => {
      const newTickets = prev.tickets.map(t => {
        if (t.folio !== folio) return t;
        if (t.lote_punto_venta !== session.pointName) return t; // guard
        if (t.estado_venta === 'Vendido' || t.estado_venta === 'Anulado') return t;
        return { ...t, estado_venta: 'Vendido' };
      });
      return { ...prev, tickets: newTickets };
    });
  }

  function resetToSeed() {
    if (!confirm('Esto reemplazarÃ¡ los datos actuales con el Excel original (seed). TambiÃ©n se limpiarÃ¡n ingresos/egresos manuales y se regenerarÃ¡n usuarios por defecto. Â¿Continuar?')) return;
    (async () => {
      const fresh = await buildFromSeedWithUsers();
      setData(fresh);
      setFilter({ q: '', lote: '', estadoVenta: '', estadoAcceso: '' });
      setPage(1);
      setScanMsg(null);
      setScanQ('');
      alert('Sistema restaurado. Usuarios por defecto regenerados (admin/Admin123!, puerta/Puerta123!, puntos/Punto123!).');
    })();
  }

  function exportBackup() {
    download(`respaldo_entradas_${new Date().toISOString().slice(0,10)}.json`, JSON.stringify(data, null, 2));
  }

  function importBackup(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !parsed.config || !Array.isArray(parsed.points) || !Array.isArray(parsed.tickets)) {
          alert('Archivo invÃ¡lido. Debe ser un respaldo JSON generado por esta app.');
          return;
        }
        const normalized = await ensureUsers(normalizeData(parsed));
        setData(normalized);
        alert('Respaldo importado correctamente.');
      } catch (err) {
        alert('No se pudo leer el JSON: ' + err.message);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function exportBaseCSV() {
    const headers = ['Folio','Localidad','Precio_Unitario','Token_QR','Lote_PuntoVenta','Estado_Venta','Estado_Acceso','Hora_Escaneo','Dispositivo_Puerta'];
    const rows = tickets.map(t => ({
      Folio: t.folio,
      Localidad: t.localidad,
      Precio_Unitario: t.precio_unitario,
      Token_QR: t.token_qr,
      Lote_PuntoVenta: t.lote_punto_venta,
      Estado_Venta: t.estado_venta,
      Estado_Acceso: t.estado_acceso,
      Hora_Escaneo: t.hora_escaneo || '',
      Dispositivo_Puerta: t.dispositivo_puerta || '',
    }));
    download('Base_Maestra.csv', toCSV(rows, headers), 'text/csv;charset=utf-8;');
  }

  function exportResumenCSV() {
    const headers = ['Punto de Venta / Promotor','Cantidad Asignada','Rango Calculado','Talonarios (x50)','Boletos en Base','Vendidos','Pendientes / Bodega','Anulados','Monto Vendido ($)','Valor Asignado ($)'];
    const rows = pointStats.map(p => ({
      'Punto de Venta / Promotor': p.nombre,
      'Cantidad Asignada': p.cantidad_asignada,
      'Rango Calculado': p.rango,
      'Talonarios (x50)': p.talonarios,
      'Boletos en Base': p.boletosEnBase,
      'Vendidos': p.vendidos,
      'Pendientes / Bodega': p.pendientesBodega,
      'Anulados': p.anulados,
      'Monto Vendido ($)': p.montoVendido,
      'Valor Asignado ($)': p.valorAsignado,
    }));
    rows.push({
      'Punto de Venta / Promotor': 'TOTAL ASIGNADO MANUAL',
      'Cantidad Asignada': total,
      'Rango Calculado': totalOk ? 'OK (4,000)' : `REVISAR: ${(4000-total)} dif.`,
      'Talonarios (x50)': pointStats.reduce((s,p)=>s+p.talonarios,0),
      'Boletos en Base': pointStats.reduce((s,p)=>s+p.boletosEnBase,0),
      'Vendidos': pointStats.reduce((s,p)=>s+p.vendidos,0),
      'Pendientes / Bodega': pointStats.reduce((s,p)=>s+p.pendientesBodega,0),
      'Anulados': pointStats.reduce((s,p)=>s+p.anulados,0),
      'Monto Vendido ($)': pointStats.reduce((s,p)=>s+p.montoVendido,0),
      'Valor Asignado ($)': pointStats.reduce((s,p)=>s+p.valorAsignado,0),
    });
    download('Resumen_Control.csv', toCSV(rows, headers), 'text/csv;charset=utf-8;');
  }

  function exportMovimientosCSV(tipo) {
    const list = tipo === 'ingresos' ? (ingresos||[]) : (egresos||[]);
    const headers = ['Fecha','Concepto','Categoria','Metodo','Referencia','Monto','Nota'];
    const rows = list.map(r => ({ Fecha: r.fecha || '', Concepto: r.concepto || '', Categoria: r.categoria || '', Metodo: r.metodo || '', Referencia: r.referencia || '', Monto: r.monto ?? '', Nota: r.nota || '' }));
    download(`${tipo}.csv`, toCSV(rows, headers), 'text/csv;charset=utf-8;');
  }

  function handleScanMark() {
    const q = scanQ.trim().toLowerCase();
    if (!q) return;
    const t = tickets.find(x => x.folio.toLowerCase() === q || String(x.token_qr).toLowerCase() === q);
    if (!t) { setScanMsg({ type: 'error', text: `No se encontrÃ³ folio/token: ${scanQ}` }); return; }
    if (t.estado_venta === 'Anulado') { setScanMsg({ type: 'error', text: `${t.folio} estÃ¡ ANULADO. No puede ingresar.` }); return; }
    if (t.estado_acceso === 'Ingresado') { setScanMsg({ type: 'warn', text: `${t.folio} ya estaba INGRESADO (${t.hora_escaneo || 'sin hora'}).` }); return; }
    updateTicket(t.folio, 'estado_acceso', 'Ingresado');
    setScanMsg({ type: 'ok', text: `Ingreso registrado: ${t.folio} (${t.lote_punto_venta}).` });
    setScanQ('');
  }

  function addIngreso() { setData(prev => ({ ...prev, ingresos: [...(prev.ingresos||[]), { id: uid(), fecha: todayISO(), concepto: '', categoria: 'Otros ingresos', metodo: 'Efectivo', referencia: '', monto: 0, nota: '' }] })); }
  function addEgreso() { setData(prev => ({ ...prev, egresos: [...(prev.egresos||[]), { id: uid(), fecha: todayISO(), concepto: '', categoria: 'Operativo', metodo: 'Efectivo', referencia: '', monto: 0, nota: '' }] })); }
  function updateIngreso(id, field, value) { setData(prev => ({ ...prev, ingresos: (prev.ingresos||[]).map(r => r.id === id ? { ...r, [field]: field === 'monto' ? (value === '' ? '' : Number(value)) : value } : r) })); }
  function updateEgreso(id, field, value) { setData(prev => ({ ...prev, egresos: (prev.egresos||[]).map(r => r.id === id ? { ...r, [field]: field === 'monto' ? (value === '' ? '' : Number(value)) : value } : r) })); }
  function removeIngreso(id) { setData(prev => ({ ...prev, ingresos: (prev.ingresos||[]).filter(r => r.id !== id) })); }
  function removeEgreso(id) { setData(prev => ({ ...prev, egresos: (prev.egresos||[]).filter(r => r.id !== id) })); }
  function printReport() { window.print(); }

  async function adminResetPassword(userId) {
    const u = (data.users || []).find(x => x.id === userId);
    if (!u) return;
    const nueva = prompt(`Nueva contraseÃ±a para ${u.username} (${u.name}):`, u.role === 'admin' ? DEFAULT_PASSWORDS.admin : u.role === 'puerta' ? DEFAULT_PASSWORDS.puerta : DEFAULT_PASSWORDS.puntoventa);
    if (!nueva) return;
    if (nueva.length < 6) { alert('La contraseÃ±a debe tener al menos 6 caracteres.'); return; }
    const hash = await sha256(nueva);
    setData(prev => ({ ...prev, users: (prev.users||[]).map(x => x.id === userId ? { ...x, passwordHash: hash } : x) }));
    alert('ContraseÃ±a actualizada.');
  }

  function toggleUserActive(userId) {
    setData(prev => ({ ...prev, users: (prev.users||[]).map(x => x.id === userId ? { ...x, active: !x.active } : x) }));
  }

  async function createPOSUsersForMissingPoints() {
    const prev = data;
    const existing = new Set((prev.users||[]).filter(u=>u.role==='puntoventa').map(u=>u.pointName));
    const missing = (prev.points||[]).filter(p => !p.es_bodega && !existing.has(p.nombre));
    if (missing.length === 0) { alert('Todos los puntos ya tienen usuario.'); return; }
    const additions = [];
    let n = (prev.users||[]).filter(u=>u.role==='puntoventa' && /^pv\d+$/.test(u.username)).length + 1;
    for (const point of missing) {
      additions.push({ id: 'u_pv_' + point.id + '_' + Math.random().toString(36).slice(2,6), username: 'pv' + n, name: point.nombre, role: 'puntoventa', pointName: point.nombre, active: true, passwordHash: await sha256(DEFAULT_PASSWORDS.puntoventa) });
      n++;
    }
    setData(prev2 => ({ ...prev2, users: [...(prev2.users||[]), ...additions] }));
    alert(`Se crearon ${additions.length} usuario(s) de punto de venta. Contraseña por defecto: ${DEFAULT_PASSWORDS.puntoventa}`);
  }

  if (booting) {
    return <div className="loading-screen"><div className="loading-card">Cargando sistema...</div></div>;
  }

  if (!session) {
    return (
      <div className="login-screen">
        <div className="login-card">
          <div className="login-brand">{config.titulo || 'SISTEMA MAESTRO DE CONTROL DE ENTRADAS'}</div>
          <div className="login-sub">{config.subtitulo || ''}</div>
          <h2 className="login-title">Inicio de sesion</h2>
          <form onSubmit={handleLogin} className="login-form">
            <label className="login-label">Usuario
              <input className="cell-input login-input" value={loginForm.username} onChange={e=>setLoginForm(f=>({...f,username:e.target.value}))} autoComplete="username" autoFocus />
            </label>
            <label className="login-label">Contrasena
              <input className="cell-input login-input" type="password" value={loginForm.password} onChange={e=>setLoginForm(f=>({...f,password:e.target.value}))} autoComplete="current-password" />
            </label>
            {loginError && <div className="login-error">{loginError}</div>}
            <button className="btn login-btn" type="submit" disabled={loginBusy}>{loginBusy ? 'Ingresando...' : 'Ingresar'}</button>
          </form>
          <div className="login-hint">
            <div><strong>Accesos por defecto (local):</strong></div>
            <div>Admin: <code>admin</code> / <code>{DEFAULT_PASSWORDS.admin}</code></div>
            <div>Puerta: <code>puerta</code> / <code>{DEFAULT_PASSWORDS.puerta}</code></div>
            <div>Punto de venta: <code>pv1</code>, <code>pv2</code>... / <code>{DEFAULT_PASSWORDS.puntoventa}</code></div>
            <div className="login-note">Nota: este control de acceso es local (en este navegador). Para seguridad multiusuario real se recomienda conectar un backend (p. ej. Supabase) con roles y RLS.</div>
          </div>
        </div>
      </div>
    );
  }

  const isAdmin = session.role === 'admin';
  const isPOS = session.role === 'puntoventa';
  const isPuerta = session.role === 'puerta';
  // guard tab by role
  const allowedTabs = isAdmin ? ['resumen','base','catalogo','ingresos','egresos','flujo','usuarios'] : isPOS ? ['pos'] : ['acceso'];
  const safeTab = allowedTabs.includes(tab) ? tab : allowedTabs[0];
  if (safeTab !== tab) setTimeout(()=>setTab(safeTab), 0);
  // (render continues below)
  // NOTE: setState in render guard is avoided by using safeTab for rendering
  const activeTab = safeTab;
  const sessionUserFresh = (users||[]).find(u => u.id === session.id);
  const sessionActive = sessionUserFresh ? sessionUserFresh.active !== false : true;
  if (!sessionActive) {
    return (
      <div className="login-screen"><div className="login-card"><h2 className="login-title">SesiÃ³n desactivada</h2><p className="muted">Tu usuario fue desactivado por un administrador.</p><button className="btn" onClick={logout}>Salir</button></div></div>
    );
  }
  return (
    <div className="app">
      <header className="topbar no-print">
        <div>
          <div className="title">{config.titulo || 'SISTEMA MAESTRO DE CONTROL DE ENTRADAS'}</div>
          <div className="subtitle">{config.subtitulo || ''}</div>
        </div>
        <div className="topbar-actions">
          <div className="user-badge">
            <span className="user-name">{session.name}</span>
            <span className="user-role">{roleLabel(session.role)}{session.pointName ? ` â€” ${session.pointName}` : ''}</span>
          </div>
          {isAdmin && <button className="btn" onClick={exportBackup}>Exportar respaldo (JSON)</button>}
          {isAdmin && <label className="btn btn-secondary">Importar respaldo<input type="file" accept="application/json" style={{display:'none'}} onChange={importBackup} /></label>}
          {isAdmin && <button className="btn btn-danger" onClick={resetToSeed}>Restaurar Excel original</button>}
          <button className="btn btn-secondary" onClick={logout}>Cerrar sesiÃ³n</button>
        </div>
      </header>

      <nav className="tabs no-print">
        {isAdmin && <button className={activeTab==='resumen'?'tab active':'tab'} onClick={()=>setTab('resumen')}>Resumen_Control</button>}
        {isAdmin && <button className={activeTab==='base'?'tab active':'tab'} onClick={()=>setTab('base')}>Base_Maestra</button>}
        {isAdmin && <button className={activeTab==='catalogo'?'tab active':'tab'} onClick={()=>setTab('catalogo')}>Catalogo_PuntosVenta</button>}
        {isAdmin && <button className={activeTab==='ingresos'?'tab active':'tab'} onClick={()=>setTab('ingresos')}>Ingresos</button>}
        {isAdmin && <button className={activeTab==='egresos'?'tab active':'tab'} onClick={()=>setTab('egresos')}>Egresos</button>}
        {isAdmin && <button className={activeTab==='flujo'?'tab active':'tab'} onClick={()=>setTab('flujo')}>Flujo_Caja</button>}
        {isAdmin && <button className={activeTab==='usuarios'?'tab active':'tab'} onClick={()=>setTab('usuarios')}>Usuarios</button>}
        {isPOS && <button className={activeTab==='pos'?'tab active':'tab'} onClick={()=>setTab('pos')}>Mi Punto de Venta</button>}
        {isPuerta && <button className={activeTab==='acceso'?'tab active':'tab'} onClick={()=>setTab('acceso')}>Control_Acceso</button>}
      </nav>
```

      {isAdmin && activeTab === 'resumen' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <div>
                <h2>Resumen_Control</h2>
                <p className="panel-sub">Control central: asignaciÃ³n, rangos, ventas y recaudaciÃ³n por punto de venta.</p>
              </div>
              <div className="panel-actions">
                <button className="btn" onClick={addPoint}>+ Agregar punto</button>
                <button className="btn btn-secondary" onClick={exportResumenCSV}>Exportar Resumen CSV</button>
              </div>
            </div>

            <div className="config-grid">
              <label className="config-field">
                <span>Localidad</span>
                <input className="cell-input" value={config.localidad || ''} onChange={e=>updateConfig('localidad', e.target.value)} />
              </label>
              <label className="config-field">
                <span>Precio unitario ($)</span>
                <input className="cell-input" type="number" min="0" step="0.01" value={config.precio ?? 0} onChange={e=>updateConfig('precio', e.target.value)} />
              </label>
              <label className="config-field config-wide">
                <span>TÃ­tulo del reporte</span>
                <input className="cell-input" value={config.titulo || ''} onChange={e=>updateConfig('titulo', e.target.value)} />
              </label>
            </div>

            <div className="table-wrap">
              <table className="table resumen-table">
                <thead>
                  <tr>
                    <th className="col-punto">Punto de Venta / Promotor</th>
                    <th className="col-num">Cantidad Asignada</th>
                    <th className="col-rango">Rango Calculado</th>
                    <th className="col-num">Talonarios (x50)</th>
                    <th className="col-num">Boletos en Base</th>
                    <th className="col-num">Vendidos</th>
                    <th className="col-num">Pendientes / Bodega</th>
                    <th className="col-num">Anulados</th>
                    <th className="col-num">Monto Vendido ($)</th>
                    <th className="col-num">Valor Asignado ($)</th>
                    <th className="col-accion">AcciÃ³n</th>
                  </tr>
                </thead>
                <tbody>
                  {pointStats.map((p, idx) => {
                    const over = !p.es_bodega && p.cantidad_asignada > 0 && p.boletosEnBase !== p.cantidad_asignada;
                    return (
                      <tr key={p.id} className={p.es_bodega ? 'row-bodega' : ''}>
                        <td>
                          <input className="cell-input" value={p.nombre} onChange={e=>updatePoint(idx,'nombre', e.target.value)} />
                        </td>
                        <td className="num">
                          <input className="cell-input num-input" type="number" min="0" step="1" value={p.cantidad_asignada} onChange={e=>updatePoint(idx,'cantidad_asignada', e.target.value)} />
                        </td>
                        <td className={`mono rango ${p.cantidad_asignada===0 ? 'muted' : ''}`}>{p.rango}</td>
                        <td className={`num ${p.talonarios>0 ? '' : 'muted'}`}>{p.talonarios}</td>
                        <td className={`num ${over ? 'warn' : ''}`}>{p.boletosEnBase}</td>
                        <td className="num">{p.vendidos}</td>
                        <td className="num">{p.pendientesBodega}</td>
                        <td className="num">{p.anulados}</td>
                        <td className="num money">${formatMoney(p.montoVendido)}</td>
                        <td className="num money">${formatMoney(p.valorAsignado)}</td>
                        <td className="center">
                          {p.es_bodega ? <span className="muted">-</span> : (
                            <button className="btn-link danger" onClick={()=>removePoint(idx)}>Quitar</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="total-row">
                    <td className="label-cell">TOTAL ASIGNADO MANUAL</td>
                    <td className="num strong">{total}</td>
                    <td className={totalOk ? 'ok-cell' : 'bad-cell'}>{totalOk ? 'OK (4,000)' : `REVISAR: Faltan/Sobran ${ (4000-total) }`}</td>
                    <td className="num strong">{pointStats.reduce((s,p)=>s+p.talonarios,0)}</td>
                    <td className="num strong">{pointStats.reduce((s,p)=>s+p.boletosEnBase,0)}</td>
                    <td className="num strong">{pointStats.reduce((s,p)=>s+p.vendidos,0)}</td>
                    <td className="num strong">{pointStats.reduce((s,p)=>s+p.pendientesBodega,0)}</td>
                    <td className="num strong">{pointStats.reduce((s,p)=>s+p.anulados,0)}</td>
                    <td className="num strong money">${formatMoney(pointStats.reduce((s,p)=>s+p.montoVendido,0))}</td>
                    <td className="num strong money">${formatMoney(pointStats.reduce((s,p)=>s+p.valorAsignado,0))}</td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="note">Cambia "Cantidad Asignada" y los rangos/lotes se recalculan automÃ¡ticamente (como en Excel). Los boletos ya marcados como Vendido/Anulado conservan su estado.</p>
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>Resumen General del Concierto</h2>
            </div>
            <div className="table-wrap">
              <table className="table summary-table">
                <thead>
                  <tr><th>Concepto</th><th className="col-num">Cantidad / Monto</th></tr>
                </thead>
                <tbody>
                  <tr><td>Localidad</td><td className="num">{summary.localidad}</td></tr>
                  <tr><td>Total Emitidos</td><td className="num">{summary.totalEmitidos}</td></tr>
                  <tr><td>En Bodega (sin asignar)</td><td className="num">{summary.enBodega}</td></tr>
                  <tr><td>Asignados a Puntos</td><td className="num">{summary.asignados}</td></tr>
                  <tr className="row-highlight"><td>Vendidos (segÃºn Base_Maestra)</td><td className="num strong">{summary.vendidos}</td></tr>
                  <tr><td>Anulados</td><td className="num">{summary.anulados}</td></tr>
                  <tr><td>Ingresados al Concierto</td><td className="num">{summary.ingresados}</td></tr>
                  <tr><td>Pendientes de Ingreso (vendidos)</td><td className="num">{summary.pendientesIngreso}</td></tr>
                  <tr className="row-money"><td>RecaudaciÃ³n Real ($)</td><td className="num strong money">${formatMoney(summary.recaudacionReal)}</td></tr>
                  <tr><td>Aforo Potencial ($) sin anulados</td><td className="num money">${formatMoney(summary.aforoPotencial)}</td></tr>
                </tbody>
              </table>
            </div>
          </section>
        </main>
      )}

      {isAdmin && activeTab === 'base' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <h2>Base_Maestra (4,000 boletos)</h2>
              <div className="panel-actions">
                <button className="btn btn-secondary" onClick={exportBaseCSV}>Exportar Base CSV</button>
              </div>
            </div>

            <div className="scan-box">
              <div className="scan-row">
                <label className="scan-label">Control rÃ¡pido (puerta): buscar Folio o Token QR y marcar Ingresado</label>
                <div className="scan-controls">
                  <input className="cell-input scan-input" placeholder="Ej: GEN-0001 o D597-4139-D" value={scanQ} onChange={e=>setScanQ(e.target.value)} onKeyDown={e=>{ if(e.key==='Enter') handleScanMark(); }} />
                  <button className="btn" onClick={handleScanMark}>Marcar Ingresado</button>
                </div>
                {scanMsg && <div className={`scan-msg ${scanMsg.type}`}>{scanMsg.text}</div>}
              </div>
            </div>

            <div className="filters">
              <input className="cell-input" placeholder="Buscar folio / token / punto..." value={filter.q} onChange={e=>setFilter(f=>({...f,q:e.target.value}))} />
              <select className="cell-input" value={filter.lote} onChange={e=>setFilter(f=>({...f,lote:e.target.value}))}>
                <option value="">Todos los puntos/lotes</option>
                {pointsWithRanges.map(p => <option key={p.nombre} value={p.nombre}>{p.nombre}</option>)}
              </select>
              <select className="cell-input" value={filter.estadoVenta} onChange={e=>setFilter(f=>({...f,estadoVenta:e.target.value}))}>
                <option value="">Estado venta (todos)</option>
                {ESTADOS_VENTA.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <select className="cell-input" value={filter.estadoAcceso} onChange={e=>setFilter(f=>({...f,estadoAcceso:e.target.value}))}>
                <option value="">Estado acceso (todos)</option>
                {ESTADOS_ACCESO.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <div className="filter-meta">Mostrando {filteredTickets.length} de {tickets.length}</div>
            </div>

            <div className="table-wrap">
              <table className="table base-table">
                <thead>
                  <tr>
                    <th>Folio</th>
                    <th>Localidad</th>
                    <th>Precio_Unitario</th>
                    <th>Token_QR</th>
                    <th>Lote_PuntoVenta</th>
                    <th>Estado_Venta</th>
                    <th>Estado_Acceso</th>
                    <th>Hora_Escaneo</th>
                    <th>Dispositivo_Puerta</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map(t => (
                    <tr key={t.folio} className={t.estado_acceso === 'Ingresado' ? 'row-ingresado' : (t.estado_venta === 'Anulado' ? 'row-anulado' : '')}>
                      <td className="mono">{t.folio}</td>
                      <td>{t.localidad}</td>
                      <td className="num">{t.precio_unitario}</td>
                      <td className="mono">{t.token_qr}</td>
                      <td className="lote-cell" title={t.lote_punto_venta}>{t.lote_punto_venta}</td>
                      <td>
                        <select className={`cell-input status-select status-${(t.estado_venta||'').toLowerCase()}`} value={t.estado_venta} onChange={e=>updateTicket(t.folio,'estado_venta', e.target.value)}>
                          {ESTADOS_VENTA.map(s => <option key={s} value={s}>{s}</option>)}
                        </select>
                      </td>
                      <td>
                        <select className={`cell-input status-select acceso-${(t.estado_acceso||'').toLowerCase()}`} value={t.estado_acceso} onChange={e=>updateTicket(t.folio,'estado_acceso', e.target.value)}>
                          {ESTADOS_ACCESO.map(s => <option key={s} value={s}>{s}</option>)}
                        </select>
                      </td>
                      <td>
                        <input className="cell-input" placeholder="YYYY-MM-DD HH:mm:ss" value={t.hora_escaneo || ''} onChange={e=>updateTicket(t.folio,'hora_escaneo', e.target.value)} />
                      </td>
                      <td>
                        <input className="cell-input" placeholder="Dispositivo / Puerta" value={t.dispositivo_puerta || ''} onChange={e=>updateTicket(t.folio,'dispositivo_puerta', e.target.value)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pagination">
              <div className="pagination-left">
                <button className="btn btn-secondary" disabled={pageSafe<=1} onClick={()=>setPage(p=>Math.max(1,p-1))}>Anterior</button>
                <span>PÃ¡gina {pageSafe} de {totalPages}</span>
                <button className="btn btn-secondary" disabled={pageSafe>=totalPages} onClick={()=>setPage(p=>Math.min(totalPages,p+1))}>Siguiente</button>
              </div>
              <div className="pagination-right">
                <label>Filas por pÃ¡gina
                  <select className="cell-input page-size" value={pageSize} onChange={e=>setPageSize(Number(e.target.value))}>
                    {[25,50,100,200,500].map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
              </div>
            </div>
          </section>
        </main>
      )}

      {isAdmin && activeTab === 'catalogo' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header">
              <h2>Catalogo_PuntosVenta (Vinculado a Resumen_Control)</h2>
            </div>
            <div className="table-wrap">
              <table className="table catalog-table">
                <thead>
                  <tr><th>#</th><th>Puntos_Venta_y_Promotores (Vinculado a Resumen_Control)</th></tr>
                </thead>
                <tbody>
                  {catalogo.map((name, i) => (
                    <tr key={i}>
                      <td className="num muted">{i+1}</td>
                      <td>{name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="note">Este catÃ¡logo se genera automÃ¡ticamente desde Resumen_Control para mantener la misma lÃ³gica del Excel.</p>
          </section>
        </main>
      )}

      {isAdmin && activeTab === 'ingresos' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <h2>Ingresos (manuales)</h2>
              <div className="panel-actions">
                <button className="btn" onClick={addIngreso}>+ Agregar ingreso</button>
                <button className="btn btn-secondary" onClick={()=>exportMovimientosCSV('ingresos')}>Exportar CSV</button>
              </div>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Concepto</th>
                    <th>CategorÃ­a</th>
                    <th>MÃ©todo</th>
                    <th>Referencia</th>
                    <th>Monto ($)</th>
                    <th>Nota</th>
                    <th>AcciÃ³n</th>
                  </tr>
                </thead>
                <tbody>
                  {(ingresos||[]).length === 0 && (
                    <tr><td colSpan="8" className="muted center" style={{padding:'18px'}}>No hay ingresos manuales registrados. La venta de boletos se calcula automÃ¡ticamente en Flujo_Caja.</td></tr>
                  )}
                  {(ingresos||[]).map(r => (
                    <tr key={r.id}>
                      <td><input className="cell-input" type="date" value={r.fecha||''} onChange={e=>updateIngreso(r.id,'fecha',e.target.value)} /></td>
                      <td><input className="cell-input" value={r.concepto||''} onChange={e=>updateIngreso(r.id,'concepto',e.target.value)} placeholder="Ej: Patrocinio, donaciÃ³n..." /></td>
                      <td>
                        <select className="cell-input" value={r.categoria||''} onChange={e=>updateIngreso(r.id,'categoria',e.target.value)}>
                          <option>Venta de boletos (manual)</option>
                          <option>Patrocinio</option>
                          <option>DonaciÃ³n</option>
                          <option>Otros ingresos</option>
                        </select>
                      </td>
                      <td>
                        <select className="cell-input" value={r.metodo||''} onChange={e=>updateIngreso(r.id,'metodo',e.target.value)}>
                          <option>Efectivo</option>
                          <option>Transferencia</option>
                          <option>Tarjeta</option>
                          <option>Otro</option>
                        </select>
                      </td>
                      <td><input className="cell-input" value={r.referencia||''} onChange={e=>updateIngreso(r.id,'referencia',e.target.value)} placeholder="No. recibo / ref" /></td>
                      <td><input className="cell-input num-input" type="number" step="0.01" value={r.monto} onChange={e=>updateIngreso(r.id,'monto',e.target.value)} /></td>
                      <td><input className="cell-input" value={r.nota||''} onChange={e=>updateIngreso(r.id,'nota',e.target.value)} /></td>
                      <td className="center"><button className="btn-link danger" onClick={()=>removeIngreso(r.id)}>Eliminar</button></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="total-row">
                    <td colSpan="5" className="label-cell">TOTAL INGRESOS MANUALES</td>
                    <td className="num strong money">${formatMoney(totalIngresosManuales)}</td>
                    <td colSpan="2"></td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="note">Nota: La recaudaciÃ³n por venta de boletos se calcula automÃ¡ticamente desde la Base_Maestra (Vendidos x Precio). AquÃ­ registra ingresos adicionales (patrocinios, donaciones, etc.).</p>
          </section>
        </main>
      )}

      {isAdmin && activeTab === 'egresos' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <h2>Egresos / Gastos</h2>
              <div className="panel-actions">
                <button className="btn" onClick={addEgreso}>+ Agregar egreso</button>
                <button className="btn btn-secondary" onClick={()=>exportMovimientosCSV('egresos')}>Exportar CSV</button>
              </div>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Concepto</th>
                    <th>CategorÃ­a</th>
                    <th>MÃ©todo</th>
                    <th>Referencia</th>
                    <th>Monto ($)</th>
                    <th>Nota</th>
                    <th>AcciÃ³n</th>
                  </tr>
                </thead>
                <tbody>
                  {(egresos||[]).length === 0 && (
                    <tr><td colSpan="8" className="muted center" style={{padding:'18px'}}>No hay egresos registrados. Agrega gastos para ver el flujo de caja.</td></tr>
                  )}
                  {(egresos||[]).map(r => (
                    <tr key={r.id}>
                      <td><input className="cell-input" type="date" value={r.fecha||''} onChange={e=>updateEgreso(r.id,'fecha',e.target.value)} /></td>
                      <td><input className="cell-input" value={r.concepto||''} onChange={e=>updateEgreso(r.id,'concepto',e.target.value)} placeholder="Ej: Sonido, publicidad..." /></td>
                      <td>
                        <select className="cell-input" value={r.categoria||''} onChange={e=>updateEgreso(r.id,'categoria',e.target.value)}>
                          <option>Operativo</option>
                          <option>Sonido / ProducciÃ³n</option>
                          <option>Publicidad</option>
                          <option>LogÃ­stica</option>
                          <option>Transporte</option>
                          <option>AlimentaciÃ³n</option>
                          <option>Permisos</option>
                          <option>Otros gastos</option>
                        </select>
                      </td>
                      <td>
                        <select className="cell-input" value={r.metodo||''} onChange={e=>updateEgreso(r.id,'metodo',e.target.value)}>
                          <option>Efectivo</option>
                          <option>Transferencia</option>
                          <option>Tarjeta</option>
                          <option>Otro</option>
                        </select>
                      </td>
                      <td><input className="cell-input" value={r.referencia||''} onChange={e=>updateEgreso(r.id,'referencia',e.target.value)} placeholder="No. factura / ref" /></td>
                      <td><input className="cell-input num-input" type="number" step="0.01" value={r.monto} onChange={e=>updateEgreso(r.id,'monto',e.target.value)} /></td>
                      <td><input className="cell-input" value={r.nota||''} onChange={e=>updateEgreso(r.id,'nota',e.target.value)} /></td>
                      <td className="center"><button className="btn-link danger" onClick={()=>removeEgreso(r.id)}>Eliminar</button></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="total-row">
                    <td colSpan="5" className="label-cell">TOTAL EGRESOS</td>
                    <td className="num strong money">${formatMoney(totalEgresos)}</td>
                    <td colSpan="2"></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        </main>
      )}

      {isAdmin && activeTab === 'flujo' && (
        <main className="content">
          <section className="panel report-panel" id="print-area">
            <div className="panel-header row-between">
              <div>
                <h2>Flujo de Caja - Reporte</h2>
                <div className="muted" style={{marginTop:4,fontSize:12}}>Generado: {nowLocalISO()} | Localidad: {config.localidad} | Precio boleto: ${formatMoney(config.precio)}</div>
              </div>
              <div className="panel-actions no-print">
                <button className="btn" onClick={printReport}>Exportar / Imprimir PDF</button>
              </div>
            </div>

            <div className="kpi-grid">
              <div className="kpi kpi-in"><div className="kpi-label">Total Ingresos</div><div className="kpi-value">${formatMoney(totalIngresos)}</div></div>
              <div className="kpi kpi-out"><div className="kpi-label">Total Egresos</div><div className="kpi-value">${formatMoney(totalEgresos)}</div></div>
              <div className={"kpi " + (saldoCaja >= 0 ? 'kpi-ok' : 'kpi-bad')}><div className="kpi-label">Saldo / Balance</div><div className="kpi-value">${formatMoney(saldoCaja)}</div></div>
            </div>

            <div className="report-grid">
              <div className="report-block">
                <h3 className="report-subtitle">Detalle de Ingresos</h3>
                <table className="table report-table">
                  <thead><tr><th>Concepto</th><th className="num">Monto ($)</th></tr></thead>
                  <tbody>
                    <tr>
                      <td>Venta de boletos (automÃ¡tico: {summary.vendidos} vendidos x ${formatMoney(config.precio)})</td>
                      <td className="num money">${formatMoney(ingresoBoletos)}</td>
                    </tr>
                    {(ingresos||[]).map(r => (
                      <tr key={r.id}>
                        <td>{r.fecha ? `[${r.fecha}] ` : ''}{r.concepto || '(Sin concepto)'}{r.categoria ? ` â€” ${r.categoria}` : ''}{r.referencia ? ` (${r.referencia})` : ''}</td>
                        <td className="num money">${formatMoney(r.monto)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="total-row"><td className="label-cell">TOTAL INGRESOS</td><td className="num strong money">${formatMoney(totalIngresos)}</td></tr>
                  </tfoot>
                </table>
              </div>

              <div className="report-block">
                <h3 className="report-subtitle">Detalle de Egresos</h3>
                <table className="table report-table">
                  <thead><tr><th>Concepto</th><th className="num">Monto ($)</th></tr></thead>
                  <tbody>
                    {(egresos||[]).length === 0 && <tr><td colSpan="2" className="muted center">Sin egresos registrados</td></tr>}
                    {(egresos||[]).map(r => (
                      <tr key={r.id}>
                        <td>{r.fecha ? `[${r.fecha}] ` : ''}{r.concepto || '(Sin concepto)'}{r.categoria ? ` â€” ${r.categoria}` : ''}{r.referencia ? ` (${r.referencia})` : ''}</td>
                        <td className="num money">${formatMoney(r.monto)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="total-row"><td className="label-cell">TOTAL EGRESOS</td><td className="num strong money">${formatMoney(totalEgresos)}</td></tr>
                  </tfoot>
                </table>
              </div>
            </div>

            <div className="report-grid">
              <div className="report-block">
                <h3 className="report-subtitle">Ingresos por categorÃ­a</h3>
                <table className="table report-table">
                  <thead><tr><th>CategorÃ­a</th><th className="num">Monto ($)</th></tr></thead>
                  <tbody>
                    <tr><td>Venta de boletos (automÃ¡tico)</td><td className="num money">${formatMoney(ingresoBoletos)}</td></tr>
                    {ingresosPorCategoria.map(g => (<tr key={g.name}><td>{g.name}</td><td className="num money">${formatMoney(g.total)}</td></tr>))}
                  </tbody>
                </table>
              </div>
              <div className="report-block">
                <h3 className="report-subtitle">Egresos por categorÃ­a</h3>
                <table className="table report-table">
                  <thead><tr><th>CategorÃ­a</th><th className="num">Monto ($)</th></tr></thead>
                  <tbody>
                    {egresosPorCategoria.length === 0 && <tr><td colSpan="2" className="muted center">Sin datos</td></tr>}
                    {egresosPorCategoria.map(g => (<tr key={g.name}><td>{g.name}</td><td className="num money">${formatMoney(g.total)}</td></tr>))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="balance-box">
              <div className="balance-row"><span>Total ingresos</span><span className="money">${formatMoney(totalIngresos)}</span></div>
              <div className="balance-row"><span>Total egresos</span><span className="money">- ${formatMoney(totalEgresos)}</span></div>
              <div className={"balance-row balance-final " + (saldoCaja >= 0 ? 'pos' : 'neg')}><span>SALDO FINAL DE CAJA</span><span className="money">${formatMoney(saldoCaja)}</span></div>
            </div>

            <p className="note no-print">Para exportar en PDF: haz clic en "Exportar / Imprimir PDF" y en la ventana de impresiÃ³n elige "Guardar como PDF".</p>
          </section>
        </main>
      )}

      {isAdmin && activeTab === 'usuarios' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <div>
                <h2>Usuarios y Roles</h2>
                <p className="panel-sub">Control de acceso por rol. Las contraseÃ±as se guardan como hash (SHA-256) en este navegador.</p>
              </div>
              <div className="panel-actions">
                <button className="btn" onClick={createPOSUsersForMissingPoints}>+ Crear usuarios para puntos faltantes</button>
              </div>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Usuario</th>
                    <th>Nombre</th>
                    <th>Rol</th>
                    <th>Punto asignado</th>
                    <th>Estado</th>
                    <th>Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {(users||[]).map(u => (
                    <tr key={u.id} className={u.active === false ? 'row-anulado' : ''}>
                      <td className="mono">{u.username}</td>
                      <td>{u.name}</td>
                      <td>{roleLabel(u.role)}</td>
                      <td>{u.pointName || <span className="muted">-</span>}</td>
                      <td>{u.active === false ? <span className="badge-off">Inactivo</span> : <span className="badge-on">Activo</span>}</td>
                      <td>
                        <div className="row-actions">
                          <button className="btn-link" onClick={()=>adminResetPassword(u.id)}>Cambiar contraseÃ±a</button>
                          {u.id !== session.id && (
                            <button className="btn-link danger" onClick={()=>toggleUserActive(u.id)}>{u.active === false ? 'Activar' : 'Desactivar'}</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="note">
              Roles: <strong>Administrador</strong> (acceso total), <strong>Punto de Venta</strong> (solo ve y actualiza sus boletos: marcar vendido), <strong>Control Puerta</strong> (solo control de acceso/escaneo).
              <br />Seguridad: para un entorno multiusuario real en internet/dispositivos mÃºltiples, conecta autenticaciÃ³n y base de datos con reglas por rol (ej. Supabase Auth + RLS). Esta versiÃ³n local protege por sesiÃ³n y hash en el navegador.
            </p>
          </section>
        </main>
      )}

      {isPOS && activeTab === 'pos' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <div>
                <h2>Mi Punto de Venta: {session.pointName || '(sin punto asignado)'}</h2>
                <p className="panel-sub">Solo puedes ver tus boletos y marcarlos como <strong>Vendido</strong> cuando se vendan.</p>
              </div>
            </div>

            <div className="kpi-grid kpi-grid-4">
              <div className="kpi"><div className="kpi-label">Boletos asignados</div><div className="kpi-value">{myStats.total}</div></div>
              <div className="kpi kpi-in"><div className="kpi-label">Vendidos</div><div className="kpi-value">{myStats.vendidos}</div></div>
              <div className="kpi"><div className="kpi-label">Pendientes</div><div className="kpi-value">{myStats.pendientes}</div></div>
              <div className="kpi kpi-in"><div className="kpi-label">Mi recaudaciÃ³n</div><div className="kpi-value">${formatMoney(myStats.montoVendido)}</div></div>
            </div>

            <div className="filters">
              <input className="cell-input" placeholder="Buscar folio / token..." value={posQ} onChange={e=>setPosQ(e.target.value)} />
              <select className="cell-input" value={posFilter} onChange={e=>setPosFilter(e.target.value)}>
                <option value="todos">Todos</option>
                <option value="pendientes">Pendientes por vender</option>
                <option value="vendidos">Vendidos</option>
                <option value="anulados">Anulados</option>
              </select>
              <div className="filter-meta">Mostrando {filteredMyTickets.length} de {myTickets.length}</div>
            </div>

            <div className="table-wrap">
              <table className="table base-table">
                <thead>
                  <tr>
                    <th>Folio</th>
                    <th>Localidad</th>
                    <th>Precio</th>
                    <th>Token_QR</th>
                    <th>Estado venta</th>
                    <th>AcciÃ³n</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMyTickets.map(t => (
                    <tr key={t.folio} className={t.estado_venta === 'Vendido' ? 'row-vendido' : (t.estado_venta === 'Anulado' ? 'row-anulado' : '')}>
                      <td className="mono">{t.folio}</td>
                      <td>{t.localidad}</td>
                      <td className="num money">${formatMoney(t.precio_unitario)}</td>
                      <td className="mono">{t.token_qr}</td>
                      <td>
                        <span className={`pill pill-${(t.estado_venta||'').toLowerCase()}`}>{t.estado_venta}</span>
                      </td>
                      <td>
                        {(t.estado_venta === 'Asignado' || t.estado_venta === 'En_Bodega') ? (
                          <button className="btn btn-sold" onClick={()=>markSoldByPOS(t.folio)}>Marcar vendido</button>
                        ) : t.estado_venta === 'Vendido' ? (
                          <span className="muted">Vendido âœ“</span>
                        ) : (
                          <span className="muted">Anulado</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredMyTickets.length === 0 && (
                    <tr><td colSpan="6" className="muted center" style={{padding:'18px'}}>No hay boletos para mostrar.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="note">Solo tu punto puede actualizar estos boletos. La acciÃ³n disponible es marcar como vendido (no se puede revertir desde este rol).</p>
          </section>
        </main>
      )}

      {isPuerta && activeTab === 'acceso' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <h2>Control de Acceso (Puerta)</h2>
              <div className="panel-actions">
                <span className="muted">Ingresados: {summary.ingresados} / Vendidos: {summary.vendidos}</span>
              </div>
            </div>

            <div className="scan-box">
              <div className="scan-row">
                <label className="scan-label">Buscar Folio o Token QR y marcar Ingresado</label>
                <div className="scan-controls">
                  <input className="cell-input scan-input" placeholder="Ej: GEN-0001 o D597-4139-D" value={scanQ} onChange={e=>setScanQ(e.target.value)} onKeyDown={e=>{ if(e.key==='Enter') handleScanMark(); }} />
                  <button className="btn" onClick={handleScanMark}>Marcar Ingresado</button>
                </div>
                {scanMsg && <div className={`scan-msg ${scanMsg.type}`}>{scanMsg.text}</div>}
              </div>
            </div>

            <div className="filters">
              <input className="cell-input" placeholder="Buscar folio / token / punto..." value={filter.q} onChange={e=>setFilter(f=>({...f,q:e.target.value}))} />
              <select className="cell-input" value={filter.estadoAcceso} onChange={e=>setFilter(f=>({...f,estadoAcceso:e.target.value}))}>
                <option value="">Estado acceso (todos)</option>
                {ESTADOS_ACCESO.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <div className="filter-meta">Mostrando {filteredTickets.length} de {tickets.length}</div>
            </div>

            <div className="table-wrap">
              <table className="table base-table">
                <thead>
                  <tr>
                    <th>Folio</th>
                    <th>Token_QR</th>
                    <th>Punto/Lote</th>
                    <th>Estado venta</th>
                    <th>Estado acceso</th>
                    <th>Hora escaneo</th>
                    <th>Dispositivo/Puerta</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map(t => (
                    <tr key={t.folio} className={t.estado_acceso === 'Ingresado' ? 'row-ingresado' : (t.estado_venta === 'Anulado' ? 'row-anulado' : '')}>
                      <td className="mono">{t.folio}</td>
                      <td className="mono">{t.token_qr}</td>
                      <td className="lote-cell" title={t.lote_punto_venta}>{t.lote_punto_venta}</td>
                      <td><span className={`pill pill-${(t.estado_venta||'').toLowerCase()}`}>{t.estado_venta}</span></td>
                      <td>
                        <select className={`cell-input status-select acceso-${(t.estado_acceso||'').toLowerCase()}`} value={t.estado_acceso} onChange={e=>updateTicket(t.folio,'estado_acceso', e.target.value)}>
                          {ESTADOS_ACCESO.map(s => <option key={s} value={s}>{s}</option>)}
                        </select>
                      </td>
                      <td>
                        <input className="cell-input" placeholder="YYYY-MM-DD HH:mm:ss" value={t.hora_escaneo || ''} onChange={e=>updateTicket(t.folio,'hora_escaneo', e.target.value)} />
                      </td>
                      <td>
                        <input className="cell-input" placeholder="Dispositivo / Puerta" value={t.dispositivo_puerta || ''} onChange={e=>updateTicket(t.folio,'dispositivo_puerta', e.target.value)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pagination">
              <div className="pagination-left">
                <button className="btn btn-secondary" disabled={pageSafe<=1} onClick={()=>setPage(p=>Math.max(1,p-1))}>Anterior</button>
                <span>PÃ¡gina {pageSafe} de {totalPages}</span>
                <button className="btn btn-secondary" disabled={pageSafe>=totalPages} onClick={()=>setPage(p=>Math.min(totalPages,p+1))}>Siguiente</button>
              </div>
              <div className="pagination-right">
                <label>Filas por pÃ¡gina
                  <select className="cell-input page-size" value={pageSize} onChange={e=>setPageSize(Number(e.target.value))}>
                    {[25,50,100,200,500].map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
              </div>
            </div>
            <p className="note">Rol Puerta: solo control de acceso. No puede modificar ventas, precios ni finanzas.</p>
          </section>
        </main>
      )}

      <footer className="footer no-print">
        <span>Datos guardados localmente en este navegador (localStorage).</span>
        <span>SesiÃ³n: {session.username} ({roleLabel(session.role)})</span>
      </footer>
    </div>
  );
}


