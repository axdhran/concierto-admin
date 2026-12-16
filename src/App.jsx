import React, { useEffect, useMemo, useState } from 'react';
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
import { supabase, usernameToEmail, emailToUsername, AUTH_EMAIL_DOMAIN, enforceSingleTabSession } from './utils/supabase.js';
import { parseExcelFile, applyExcelImport } from './utils/excelImport.js';
import { downloadReportPdf, formatPdfMoney } from './utils/pdf.js';

function roleLabel(role) {
  if (role === 'admin') return 'Administrador';
  if (role === 'puntoventa') return 'Punto de venta';
  if (role === 'puerta') return 'Control de puerta';
  return role || '';
}

function defaultTabForRole(role) {
  if (role === 'admin') return 'resumen';
  if (role === 'puntoventa') return 'pos';
  if (role === 'puerta') return 'acceso';
  return 'resumen';
}

function mapPoint(r) {
  return {
    id: r.id,
    nombre: r.nombre,
    cantidad_asignada: Number(r.cantidad_asignada) || 0,
    es_bodega: !!r.es_bodega,
    orden: Number(r.orden) || 0,
  };
}
function mapTicket(r) {
  return {
    folio: r.folio,
    folio_num: r.folio_num,
    localidad: r.localidad,
    precio_unitario: Number(r.precio_unitario) || 0,
    token_qr: r.token_qr,
    lote_punto_venta: r.lote_punto_venta || '',
    estado_venta: r.estado_venta,
    estado_acceso: r.estado_acceso,
    hora_escaneo: r.hora_escaneo || '',
    dispositivo_puerta: r.dispositivo_puerta || '',
  };
}
function mapIngreso(r) {
  return { id: r.id, fecha: r.fecha || '', concepto: r.concepto || '', categoria: r.categoria || '', metodo: r.metodo || '', referencia: r.referencia || '', monto: Number(r.monto) || 0, nota: r.nota || '' };
}
function mapEgreso(r) {
  return { id: r.id, fecha: r.fecha || '', concepto: r.concepto || '', categoria: r.categoria || '', metodo: r.metodo || '', referencia: r.referencia || '', monto: Number(r.monto) || 0, nota: r.nota || '' };
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState('');
  const [session, setSession] = useState(null); // supabase session
  const [profile, setProfile] = useState(null); // {id, username, name, role, point_name, active}
  const [config, setConfig] = useState({ titulo: 'SISTEMA MAESTRO DE CONTROL DE ENTRADAS', subtitulo: '', localidad: 'General', precio: 25 });
  const [points, setPoints] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [ingresos, setIngresos] = useState([]);
  const [egresos, setEgresos] = useState([]);
  const [profiles, setProfiles] = useState([]); // admin only

  const [tab, setTab] = useState('resumen');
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
  const [savingMsg, setSavingMsg] = useState('');
  const [importPreview, setImportPreview] = useState(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importMsg, setImportMsg] = useState('');
  const [importError, setImportError] = useState('');
  const [replaceMissing, setReplaceMissing] = useState(false);

  async function loadProfile(userId) {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function fetchAllTickets() {
    const all = [];
    const pageSize = 1000;
    let from = 0;
    while (true) {
      const { data, error } = await supabase.from('tickets').select('*').order('folio_num', { ascending: true }).range(from, from + pageSize - 1);
      if (error) throw error;
      const chunk = data || [];
      all.push(...chunk);
      if (chunk.length < pageSize) break;
      from += pageSize;
    }
    return all.map(mapTicket);
  }

  async function loadAll(role) {
    const [cfgRes, ptsRes, tixRes] = await Promise.all([
      supabase.from('config').select('*').eq('id', 1).maybeSingle(),
      supabase.from('points').select('*').order('orden', { ascending: true }),
      Promise.resolve(null),
    ]);
    if (cfgRes.error) throw cfgRes.error;
    if (ptsRes.error) throw ptsRes.error;
    const ticketRows = await fetchAllTickets();
    if (cfgRes.data) setConfig({
      titulo: cfgRes.data.titulo || '',
      subtitulo: cfgRes.data.subtitulo || '',
      localidad: cfgRes.data.localidad || 'General',
      precio: Number(cfgRes.data.precio) || 0,
    });
    setPoints((ptsRes.data || []).map(mapPoint));
    setTickets(ticketRows);

    if (role === 'admin') {
      const [ingRes, egrRes, profRes] = await Promise.all([
        supabase.from('ingresos').select('*').order('created_at', { ascending: true }),
        supabase.from('egresos').select('*').order('created_at', { ascending: true }),
        supabase.from('profiles').select('*').order('created_at', { ascending: true }),
      ]);
      if (ingRes.error) throw ingRes.error;
      if (egrRes.error) throw egrRes.error;
      if (profRes.error) throw profRes.error;
      setIngresos((ingRes.data || []).map(mapIngreso));
      setEgresos((egrRes.data || []).map(mapEgreso));
      setProfiles(profRes.data || []);
    } else {
      setIngresos([]);
      setEgresos([]);
      setProfiles([]);
    }
  }

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await enforceSingleTabSession();
        const { data } = await supabase.auth.getSession();
        if (!mounted) return;
        const sess = data.session || null;
        setSession(sess);
        if (sess?.user) {
          const p = await loadProfile(sess.user.id);
          if (!mounted) return;
          setProfile(p);
          if (p?.active) {
            setTab(defaultTabForRole(p.role));
            await loadAll(p.role);
          }
        }
      } catch (e) {
        console.error(e);
        if (mounted) setBootError(e.message || String(e));
      } finally {
        if (mounted) setBooting(false);
      }
    })();

    const { data: sub } = supabase.auth.onAuthStateChange(async (_event, newSession) => {
      setSession(newSession || null);
      if (!newSession?.user) {
        setProfile(null);
        setTickets([]); setPoints([]); setIngresos([]); setEgresos([]); setProfiles([]);
        return;
      }
      try {
        const p = await loadProfile(newSession.user.id);
        setProfile(p);
        if (p?.active) {
          setTab(defaultTabForRole(p.role));
          await loadAll(p.role);
        }
      } catch (e) {
        console.error(e);
        setBootError(e.message || String(e));
      }
    });
    return () => { mounted = false; sub.subscription.unsubscribe(); };
  }, []);

  // realtime refresh (simple): reload on changes
  useEffect(() => {
    if (!profile?.active) return;
    const channel = supabase.channel('concert-admin-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, async () => {
        try { setTickets(await fetchAllTickets()); } catch (e) { console.error(e); }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'points' }, async () => {
        const { data } = await supabase.from('points').select('*').order('orden', { ascending: true });
        if (data) setPoints(data.map(mapPoint));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'config' }, async () => {
        const { data } = await supabase.from('config').select('*').eq('id', 1).maybeSingle();
        if (data) setConfig({ titulo: data.titulo || '', subtitulo: data.subtitulo || '', localidad: data.localidad || 'General', precio: Number(data.precio) || 0 });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ingresos' }, async () => {
        if (profile.role !== 'admin') return;
        const { data } = await supabase.from('ingresos').select('*').order('created_at', { ascending: true });
        if (data) setIngresos(data.map(mapIngreso));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'egresos' }, async () => {
        if (profile.role !== 'admin') return;
        const { data } = await supabase.from('egresos').select('*').order('created_at', { ascending: true });
        if (data) setEgresos(data.map(mapEgreso));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, async () => {
        const p = await loadProfile(profile.id);
        if (p) setProfile(p);
        if (profile.role === 'admin') {
          const { data } = await supabase.from('profiles').select('*').order('created_at', { ascending: true });
          if (data) setProfiles(data);
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [profile?.id, profile?.role, profile?.active]);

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

  const myPointName = profile?.role === 'puntoventa' ? profile.point_name : '';
  const myTickets = useMemo(() => tickets.filter(t => t.lote_punto_venta === myPointName), [tickets, myPointName]);
  const myStats = useMemo(() => {
    const vendidos = myTickets.filter(t => t.estado_venta === 'Vendido').length;
    const anulados = myTickets.filter(t => t.estado_venta === 'Anulado').length;
    const pendientes = myTickets.filter(t => t.estado_venta === 'Asignado' || t.estado_venta === 'En_Bodega').length;
    const precio = Number(config.precio) || 0;
    return { total: myTickets.length, vendidos, anulados, pendientes, montoVendido: vendidos * precio };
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
      const email = usernameToEmail(loginForm.username);
      const password = loginForm.password;
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      const p = await loadProfile(data.user.id);
      if (!p) throw new Error('Tu usuario no tiene perfil asignado. Pide al administrador que lo configure.');
      if (!p.active) throw new Error('Tu usuario está inactivo.');
      setProfile(p);
      setTab(defaultTabForRole(p.role));
      await loadAll(p.role);
      setLoginForm({ username: '', password: '' });
    } catch (err) {
      setLoginError(err.message || 'No se pudo iniciar sesión.');
    } finally {
      setLoginBusy(false);
    }
  }

  async function logout() {
    await supabase.auth.signOut();
    setSession(null);
    setProfile(null);
    setPoints([]); setTickets([]); setIngresos([]); setEgresos([]); setProfiles([]);
  }

  function flash(msg) {
    setSavingMsg(msg);
    setTimeout(() => setSavingMsg(''), 1800);
  }
  function errMsg(e) { alert(e?.message || String(e)); }

  async function updateConfig(field, value) {
    const next = { ...config, [field]: value };
    if (field === 'precio') next.precio = Number(value) || 0;
    setConfig(next);
    const payload = { id: 1, titulo: next.titulo, subtitulo: next.subtitulo, localidad: next.localidad, precio: Number(next.precio) || 0 };
    const { error } = await supabase.from('config').upsert(payload);
    if (error) return errMsg(error);
    if (field === 'precio' || field === 'localidad') {
      // update tickets price/localidad in DB in batches
      const precio = Number(next.precio) || 0;
      const localidad = next.localidad;
      setTickets(prev => prev.map(t => ({ ...t, precio_unitario: precio, localidad })));
      // batch update by ranges of folio_num
      for (let start = 1; start <= 4000; start += 500) {
        const end = start + 499;
        const { error: e2 } = await supabase.from('tickets').update({ precio_unitario: precio, localidad }).gte('folio_num', start).lte('folio_num', end);
        if (e2) return errMsg(e2);
      }
      flash('Configuración actualizada');
    }
  }

  async function persistPointsAndTickets(newPoints, newTickets) {
    setPoints(newPoints);
    setTickets(newTickets);
    // upsert points
    for (const p of newPoints) {
      const { error } = await supabase.from('points').upsert({ id: p.id, nombre: p.nombre, cantidad_asignada: Number(p.cantidad_asignada) || 0, es_bodega: !!p.es_bodega, orden: Number(p.orden) || 0 });
      if (error) return errMsg(error);
    }
    // update tickets that changed lote/estado
    // build map of old? we just compare by sending changed ones
    const changed = newTickets.filter((t, i) => {
      const o = tickets[i];
      return !o || o.lote_punto_venta !== t.lote_punto_venta || o.estado_venta !== t.estado_venta;
    });
    for (let i = 0; i < changed.length; i += 200) {
      const chunk = changed.slice(i, i + 200);
      // upsert chunk
      const payload = chunk.map(t => ({
        folio: t.folio, folio_num: t.folio_num, localidad: t.localidad, precio_unitario: Number(t.precio_unitario)||0,
        token_qr: t.token_qr, lote_punto_venta: t.lote_punto_venta, estado_venta: t.estado_venta,
        estado_acceso: t.estado_acceso, hora_escaneo: t.hora_escaneo || null, dispositivo_puerta: t.dispositivo_puerta || null,
      }));
      const { error } = await supabase.from('tickets').upsert(payload, { onConflict: 'folio' });
      if (error) return errMsg(error);
    }
    flash('Distribución guardada');
  }

  async function updatePoint(index, field, value) {
    const newPoints = points.map((p, i) => i === index ? { ...p, [field]: field === 'cantidad_asignada' ? (value === '' ? '' : Number(value)) : value } : p);
    const ranged = computeRanges(newPoints.map(p => ({ ...p, cantidad_asignada: Number(p.cantidad_asignada) || 0 })));
    const newTickets = assignLotes(ranged, tickets, { preserveManual: true });
    // sync point_name in profiles if name changed
    const oldName = points[index]?.nombre;
    const newName = newPoints[index]?.nombre;
    await persistPointsAndTickets(newPoints, newTickets);
    if (oldName && newName && oldName !== newName) {
      const { error } = await supabase.from('profiles').update({ point_name: newName }).eq('point_name', oldName);
      if (error) return errMsg(error);
      setProfiles(prev => prev.map(u => u.point_name === oldName ? { ...u, point_name: newName, name: u.name === oldName ? newName : u.name } : u));
      if (profile?.point_name === oldName) setProfile(prev => ({ ...prev, point_name: newName }));
    }
  }

  async function addPoint() {
    const nextId = points.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1;
    const nombre = `Punto de venta ${nextId}`;
    const newPoint = { id: nextId, nombre, cantidad_asignada: 0, es_bodega: false, orden: points.length + 1 };
    const { error } = await supabase.from('points').insert(newPoint);
    if (error) return errMsg(error);
    setPoints(prev => [...prev, newPoint]);
  }

  async function removePoint(index) {
    const p = points[index];
    if (!p) return;
    if (p.es_bodega) { alert('No se puede eliminar Bodega_Central.'); return; }
    const ticketsInPoint = tickets.filter(t => t.lote_punto_venta === p.nombre && (t.estado_venta === 'Vendido' || t.estado_venta === 'Anulado')).length;
    if (ticketsInPoint > 0 && !confirm(`Este punto tiene ${ticketsInPoint} boletos vendidos/anulados. Si lo eliminas, sus boletos no vendidos se reasignarán según la nueva distribución. ¿Continuar?`)) return;
    const newPoints = points.filter((_, i) => i !== index);
    const ranged = computeRanges(newPoints.map(x => ({ ...x, cantidad_asignada: Number(x.cantidad_asignada) || 0 })));
    const newTickets = assignLotes(ranged, tickets, { preserveManual: true });
    const { error: delErr } = await supabase.from('points').delete().eq('id', p.id);
    if (delErr) return errMsg(delErr);
    await persistPointsAndTickets(newPoints, newTickets);
    // deactivate linked profiles
    await supabase.from('profiles').update({ active: false, point_name: p.nombre + ' (eliminado)' }).eq('point_name', p.nombre);
  }

  async function updateTicket(folio, field, value) {
    const patch = { [field]: value };
    if (field === 'estado_acceso' && value === 'Ingresado') {
      const t = tickets.find(x => x.folio === folio);
      if (t && !t.hora_escaneo) patch.hora_escaneo = nowLocalISO();
    }
    setTickets(prev => prev.map(t => t.folio === folio ? { ...t, ...patch } : t));
    const { error } = await supabase.from('tickets').update(patch).eq('folio', folio);
    if (error) { errMsg(error); await loadAll(profile.role); }
  }

  async function markSoldByPOS(folio) {
    if (!profile || profile.role !== 'puntoventa') return;
    const t = tickets.find(x => x.folio === folio);
    if (!t || t.lote_punto_venta !== profile.point_name) return;
    if (t.estado_venta === 'Vendido' || t.estado_venta === 'Anulado') return;
    setTickets(prev => prev.map(x => x.folio === folio ? { ...x, estado_venta: 'Vendido' } : x));
    const { error } = await supabase.from('tickets').update({ estado_venta: 'Vendido' }).eq('folio', folio);
    if (error) { errMsg(error); await loadAll(profile.role); }
  }

  async function handleScanMark() {
    const q = scanQ.trim().toLowerCase();
    if (!q) return;
    const t = tickets.find(x => x.folio.toLowerCase() === q || String(x.token_qr).toLowerCase() === q);
    if (!t) { setScanMsg({ type: 'error', text: `No se encontró folio/token: ${scanQ}` }); return; }
    if (t.estado_venta === 'Anulado') { setScanMsg({ type: 'error', text: `${t.folio} está ANULADO. No puede ingresar.` }); return; }
    if (t.estado_acceso === 'Ingresado') { setScanMsg({ type: 'warn', text: `${t.folio} ya estaba INGRESADO (${t.hora_escaneo || 'sin hora'}).` }); return; }
    await updateTicket(t.folio, 'estado_acceso', 'Ingresado');
    setScanMsg({ type: 'ok', text: `Ingreso registrado: ${t.folio} (${t.lote_punto_venta}).` });
    setScanQ('');
  }

  // ingresos / egresos
  async function addIngreso() {
    const row = { id: uid(), fecha: todayISO(), concepto: '', categoria: 'Otros ingresos', metodo: 'Efectivo', referencia: '', monto: 0, nota: '' };
    setIngresos(prev => [...prev, row]);
    const { error } = await supabase.from('ingresos').insert(row);
    if (error) errMsg(error);
  }
  async function addEgreso() {
    const row = { id: uid(), fecha: todayISO(), concepto: '', categoria: 'Operativo', metodo: 'Efectivo', referencia: '', monto: 0, nota: '' };
    setEgresos(prev => [...prev, row]);
    const { error } = await supabase.from('egresos').insert(row);
    if (error) errMsg(error);
  }
  async function updateIngreso(id, field, value) {
    const val = field === 'monto' ? (value === '' ? 0 : Number(value)) : value;
    setIngresos(prev => prev.map(r => r.id === id ? { ...r, [field]: val } : r));
    const { error } = await supabase.from('ingresos').update({ [field]: val }).eq('id', id);
    if (error) errMsg(error);
  }
  async function updateEgreso(id, field, value) {
    const val = field === 'monto' ? (value === '' ? 0 : Number(value)) : value;
    setEgresos(prev => prev.map(r => r.id === id ? { ...r, [field]: val } : r));
    const { error } = await supabase.from('egresos').update({ [field]: val }).eq('id', id);
    if (error) errMsg(error);
  }
  async function removeIngreso(id) {
    setIngresos(prev => prev.filter(r => r.id !== id));
    const { error } = await supabase.from('ingresos').delete().eq('id', id);
    if (error) errMsg(error);
  }
  async function removeEgreso(id) {
    setEgresos(prev => prev.filter(r => r.id !== id));
    const { error } = await supabase.from('egresos').delete().eq('id', id);
    if (error) errMsg(error);
  }

  function exportBaseCSV() {
    const headers = ['Folio','Localidad','Precio unitario','Token QR','Punto de venta / lote','Estado de venta','Estado de acceso','Hora de escaneo','Dispositivo / puerta'];
    const rows = tickets.map(t => ({ 'Folio': t.folio, 'Localidad': t.localidad, 'Precio unitario': t.precio_unitario, 'Token QR': t.token_qr, 'Punto de venta / lote': t.lote_punto_venta, 'Estado de venta': t.estado_venta, 'Estado de acceso': t.estado_acceso, 'Hora de escaneo': t.hora_escaneo || '', 'Dispositivo / puerta': t.dispositivo_puerta || '' }));
    download('base-maestra.csv', toCSV(rows, headers), 'text/csv;charset=utf-8;');
  }
  function exportResumenCSV() {
    const headers = ['Punto de venta / promotor','Cantidad asignada','Rango calculado','Talonarios (x50)','Boletos en base','Vendidos','Pendientes / bodega','Anulados','Monto vendido ($)','Valor asignado ($)'];
    const rows = pointStats.map(p => ({ 'Punto de venta / promotor': p.nombre, 'Cantidad asignada': p.cantidad_asignada, 'Rango calculado': p.rango, 'Talonarios (x50)': p.talonarios, 'Boletos en base': p.boletosEnBase, 'Vendidos': p.vendidos, 'Pendientes / bodega': p.pendientesBodega, 'Anulados': p.anulados, 'Monto vendido ($)': p.montoVendido, 'Valor asignado ($)': p.valorAsignado }));
    rows.push({ 'Punto de venta / promotor': 'Total asignado manual', 'Cantidad asignada': total, 'Rango calculado': totalOk ? 'OK (4,000)' : `REVISAR: ${(4000-total)} dif.`, 'Talonarios (x50)': pointStats.reduce((s,p)=>s+p.talonarios,0), 'Boletos en base': pointStats.reduce((s,p)=>s+p.boletosEnBase,0), 'Vendidos': pointStats.reduce((s,p)=>s+p.vendidos,0), 'Pendientes / bodega': pointStats.reduce((s,p)=>s+p.pendientesBodega,0), 'Anulados': pointStats.reduce((s,p)=>s+p.anulados,0), 'Monto vendido ($)': pointStats.reduce((s,p)=>s+p.montoVendido,0), 'Valor asignado ($)': pointStats.reduce((s,p)=>s+p.valorAsignado,0) });
    download('resumen-de-control.csv', toCSV(rows, headers), 'text/csv;charset=utf-8;');
  }
  function exportMovimientosCSV(tipo) {
    const list = tipo === 'ingresos' ? (ingresos||[]) : (egresos||[]);
    const headers = ['Fecha','Concepto','Categoria','Metodo','Referencia','Monto','Nota'];
    const rows = list.map(r => ({ Fecha: r.fecha || '', Concepto: r.concepto || '', Categoria: r.categoria || '', Metodo: r.metodo || '', Referencia: r.referencia || '', Monto: r.monto ?? '', Nota: r.nota || '' }));
    download(`${tipo}.csv`, toCSV(rows, headers), 'text/csv;charset=utf-8;');
  }
  function download(filename, content, type = 'application/json') {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  }
  function toCSV(rows, headers) {
    const esc = (v) => { const s = v == null ? '' : String(v); if (/["\n,]/.test(s)) return '"' + s.replace(/"/g, '""') + '"'; return s; };
    const lines = [headers.map(esc).join(',')];
    for (const row of rows) lines.push(headers.map(h => esc(row[h])).join(','));
    return lines.join('\n');
  }
  function pdfMeta() {
    return [
      `Generado: ${nowLocalISO()}`,
      `Localidad: ${config.localidad} | Precio del boleto: ${formatPdfMoney(config.precio)}`,
      `Usuario: ${profile?.name || profile?.username || ''} (${roleLabel(profile?.role)})`,
    ];
  }

  function pdfResumen() {
    const columns = ['Punto de venta', 'Cantidad', 'Rango', 'Talonarios', 'En base', 'Vendidos', 'Pendientes', 'Anulados', 'Monto', 'Valor'];
    const rows = pointStats.map((p) => [
      p.nombre,
      p.cantidad_asignada,
      p.rango,
      p.talonarios,
      p.boletosEnBase,
      p.vendidos,
      p.pendientesBodega,
      p.anulados,
      formatPdfMoney(p.montoVendido),
      formatPdfMoney(p.valorAsignado),
    ]);
    downloadReportPdf({
      title: 'Resumen de control',
      subtitle: config.subtitulo || config.titulo,
      meta: pdfMeta(),
      kpis: [
        { label: 'Total asignado', value: total },
        { label: 'Total vendido', value: pointStats.reduce((s, p) => s + p.vendidos, 0) },
        { label: 'Recaudación', value: formatPdfMoney(summary.recaudacionReal), tone: 'good' },
      ],
      tables: [
        { title: 'Puntos de venta y promotores', columns, rows },
        {
          title: 'Resumen general',
          columns: ['Concepto', 'Valor'],
          rows: [
            ['Total emitidos', summary.totalEmitidos],
            ['En bodega', summary.enBodega],
            ['Asignados', summary.asignados],
            ['Vendidos', summary.vendidos],
            ['Anulados', summary.anulados],
            ['Ingresados', summary.ingresados],
            ['Pendientes de ingreso', summary.pendientesIngreso],
            ['Recaudación real', formatPdfMoney(summary.recaudacionReal)],
            ['Aforo potencial', formatPdfMoney(summary.aforoPotencial)],
          ],
        },
      ],
      filename: 'resumen-de-control.pdf',
    });
  }

  function pdfBase() {
    const source = filteredTickets;
    const rows = source.slice(0, 5000).map((t) => [
      t.folio,
      t.localidad,
      formatPdfMoney(t.precio_unitario),
      t.token_qr,
      t.lote_punto_venta,
      t.estado_venta,
      t.estado_acceso,
      t.hora_escaneo || '-',
      t.dispositivo_puerta || '-',
    ]);
    downloadReportPdf({
      title: 'Base maestra',
      subtitle: `${source.length} boletos en la selección actual`,
      meta: pdfMeta(),
      tables: [
        {
          title: source.length > 5000 ? 'Primeros 5.000 registros de la selección' : 'Detalle de boletos',
          columns: ['Folio', 'Localidad', 'Precio', 'Token QR', 'Punto / lote', 'Estado venta', 'Estado acceso', 'Hora escaneo', 'Dispositivo'],
          rows,
          columnStyles: { 3: { cellWidth: 95 } },
        },
      ],
      filename: 'base-maestra.pdf',
    });
  }

  function pdfMovimientos(tipo) {
    const list = tipo === 'ingresos' ? ingresos : egresos;
    const total = tipo === 'ingresos' ? totalIngresosManuales : totalEgresos;
    const rows = list.map((r) => [r.fecha || '-', r.concepto || '-', r.categoria || '-', r.metodo || '-', r.referencia || '-', formatPdfMoney(r.monto), r.nota || '-']);
    downloadReportPdf({
      title: tipo === 'ingresos' ? 'Ingresos manuales' : 'Egresos',
      subtitle: `${list.length} registros`,
      meta: pdfMeta(),
      kpis: [{ label: tipo === 'ingresos' ? 'Total ingresos manuales' : 'Total egresos', value: formatPdfMoney(total), tone: tipo === 'ingresos' ? 'good' : 'bad' }],
      tables: [{ columns: ['Fecha', 'Concepto', 'Categoría', 'Método', 'Referencia', 'Monto', 'Nota'], rows }],
      filename: `${tipo}.pdf`,
    });
  }

  function pdfCatalogo() {
    downloadReportPdf({
      title: 'Catálogo de puntos de venta',
      subtitle: 'Generado desde Resumen de control',
      meta: pdfMeta(),
      tables: [{ columns: ['#', 'Punto de venta / promotor'], rows: catalogo.map((name, i) => [i + 1, name]) }],
      filename: 'catalogo-de-puntos-de-venta.pdf',
    });
  }

  function pdfFlujo() {
    downloadReportPdf({
      title: 'Flujo de caja',
      subtitle: 'Reporte financiero del evento',
      meta: pdfMeta(),
      kpis: [
        { label: 'Total ingresos', value: formatPdfMoney(totalIngresos), tone: 'good' },
        { label: 'Total egresos', value: formatPdfMoney(totalEgresos), tone: 'bad' },
        { label: 'Saldo final', value: formatPdfMoney(saldoCaja), tone: saldoCaja >= 0 ? 'good' : 'bad' },
      ],
      tables: [
        {
          title: 'Detalle de ingresos',
          columns: ['Concepto', 'Monto'],
          rows: [
            [`Venta de boletos (${summary.vendidos} vendidos x ${formatPdfMoney(config.precio)})`, formatPdfMoney(ingresoBoletos)],
            ...ingresos.map((r) => [`${r.fecha ? `[${r.fecha}] ` : ''}${r.concepto || '(Sin concepto)'}${r.categoria ? ` — ${r.categoria}` : ''}`, formatPdfMoney(r.monto)]),
            ['Total ingresos', formatPdfMoney(totalIngresos)],
          ],
        },
        {
          title: 'Detalle de egresos',
          columns: ['Concepto', 'Monto'],
          rows: [
            ...egresos.map((r) => [`${r.fecha ? `[${r.fecha}] ` : ''}${r.concepto || '(Sin concepto)'}${r.categoria ? ` — ${r.categoria}` : ''}`, formatPdfMoney(r.monto)]),
            ...(egresos.length ? [] : [['Sin egresos registrados', '0.00']]),
            ['Total egresos', formatPdfMoney(totalEgresos)],
          ],
        },
      ],
      filename: 'flujo-de-caja.pdf',
    });
  }

  async function handleExcelFileChange(e) {
    const file = e.target.files?.[0];
    setImportPreview(null);
    setImportError('');
    setImportMsg('');
    if (!file) return;
    try {
      setImportBusy(true);
      const parsed = await parseExcelFile(file);
      setImportPreview(parsed);
      setImportMsg(`Archivo listo: ${parsed.stats.puntos} puntos y ${parsed.stats.boletos} boletos.`);
    } catch (err) {
      setImportError(err.message || 'No se pudo leer el archivo de Excel.');
    } finally {
      setImportBusy(false);
      e.target.value = '';
    }
  }

  async function handleApplyExcelImport() {
    if (!importPreview) return;
    const extra = replaceMissing ? '\nSe eliminarán los boletos que no aparezcan en el archivo.' : '';
    if (!confirm(`Se actualizarán ${importPreview.stats.boletos} boletos y ${importPreview.stats.puntos} puntos de venta en Supabase.${extra}\n\n¿Continuar?`)) return;
    try {
      setImportBusy(true);
      setImportError('');
      setImportMsg('');
      await applyExcelImport(importPreview, {
        replaceMissing,
        onProgress: (msg) => setImportMsg(msg),
      });
      await loadAll(profile.role);
      setImportMsg(`Importación completada: ${importPreview.stats.boletos} boletos actualizados.`);
      setImportPreview(null);
    } catch (err) {
      setImportError(err.message || 'No se pudo aplicar la importación.');
    } finally {
      setImportBusy(false);
    }
  }

  // Admin: create auth user (username/password) and profile
  async function createUserAccount(form) {
    const username = String(form.username || '').trim().toLowerCase();
    const password = String(form.password || '');
    const name = String(form.name || '').trim() || username;
    const role = form.role || 'puntoventa';
    const point_name = role === 'puntoventa' ? (form.point_name || '') : null;
    if (!username) throw new Error('Usuario requerido.');
    if (password.length < 6) throw new Error('La contraseña debe tener al menos 6 caracteres.');
    const email = usernameToEmail(username);

    // secondary client so we don't replace admin session
    const { createClient } = await import('@supabase/supabase-js');
    const temp = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { data, error } = await temp.auth.signUp({ email, password, options: { data: { username, name, role } } });
    if (error) throw error;
    const newId = data?.user?.id;
    if (!newId) throw new Error('No se pudo crear el usuario (revisa confirmación de correo en Supabase).');

    // upsert profile as admin
    const { error: pErr } = await supabase.from('profiles').upsert({ id: newId, username, name, role, point_name, active: true });
    if (pErr) throw pErr;
    const { data: profs } = await supabase.from('profiles').select('*').order('created_at', { ascending: true });
    if (profs) setProfiles(profs);
  }

  async function updateProfileRow(id, patch) {
    setProfiles(prev => prev.map(p => p.id === id ? { ...p, ...patch } : p));
    const { error } = await supabase.from('profiles').update(patch).eq('id', id);
    if (error) { errMsg(error); const { data } = await supabase.from('profiles').select('*').order('created_at', { ascending: true }); if (data) setProfiles(data); }
  }

  const isAdmin = profile?.role === 'admin';
  const isPOS = profile?.role === 'puntoventa';
  const isPuerta = profile?.role === 'puerta';
  const allowedTabs = isAdmin ? ['resumen','base','catalogo','ingresos','egresos','flujo','importar','usuarios'] : isPOS ? ['pos'] : ['acceso'];
  const safeTab = allowedTabs.includes(tab) ? tab : allowedTabs[0];

  if (booting) {
    return <div className="loading-screen"><div className="loading-card">Cargando sistema...</div></div>;
  }

  if (bootError) {
    return <div className="loading-screen"><div className="loading-card"><div style={{fontWeight:700, marginBottom:8}}>Error al conectar</div><div style={{marginBottom:12}}>{bootError}</div><div className="muted">Verifica la URL/KEY de Supabase y que ejecutaste el SQL de migración.</div></div></div>;
  }

  if (!session || !profile) {
    return (
      <div className="login-screen">
        <div className="login-card">
          <div className="login-brand">{config.titulo || 'SISTEMA MAESTRO DE CONTROL DE ENTRADAS'}</div>
          <div className="login-sub">{config.subtitulo || 'Acceso seguro multi-dispositivo'}</div>
          <h2 className="login-title">Inicio de sesión</h2>
          <form onSubmit={handleLogin} className="login-form">
            <label className="login-label">Usuario
              <input className="cell-input login-input" value={loginForm.username} onChange={e=>setLoginForm(f=>({...f,username:e.target.value}))} autoComplete="username" autoFocus />
            </label>
            <label className="login-label">Contraseña
              <input className="cell-input login-input" type="password" value={loginForm.password} onChange={e=>setLoginForm(f=>({...f,password:e.target.value}))} autoComplete="current-password" />
            </label>
            {loginError && <div className="login-error">{loginError}</div>}
            <button className="btn login-btn" type="submit" disabled={loginBusy}>{loginBusy ? 'Ingresando...' : 'Ingresar'}</button>
          </form>
          <div className="login-hint">
            <div><strong>Acceso multi-dispositivo</strong></div>
            <div className="login-note">Usa el usuario y contraseña asignados por el administrador.</div>
            <div>La sesión queda activa solo en esta pestaña. Si abres el enlace en otra pestaña o navegador, deberás iniciar sesión de nuevo.</div>
          </div>
        </div>
      </div>
    );
  }

  if (!profile.active) {
    return (
      <div className="login-screen"><div className="login-card"><h2 className="login-title">Usuario inactivo</h2><p className="muted">Tu usuario está desactivado. Contacta al administrador.</p><button className="btn" onClick={logout}>Salir</button></div></div>
    );
  }

  const activeTab = safeTab;

  return (
    <div className="app">
      <header className="topbar no-print">
        <div>
          <div className="title">{config.titulo || 'SISTEMA MAESTRO DE CONTROL DE ENTRADAS'}</div>
          
        </div>
        <div className="topbar-actions">
          <div className="user-badge">
            <span className="user-name">{profile.name || profile.username || emailToUsername(session.user?.email)}</span>
            <span className="user-role">{roleLabel(profile.role)}{profile.point_name ? `  —  ${profile.point_name}` : ''}</span>
          </div>
          <button className="btn btn-secondary" onClick={logout}>Cerrar sesión</button>
        </div>
      </header>

      <nav className="tabs no-print">
        {isAdmin && <button className={activeTab==='resumen'?'tab active':'tab'} onClick={()=>setTab('resumen')}>Resumen de control</button>}
        {isAdmin && <button className={activeTab==='base'?'tab active':'tab'} onClick={()=>setTab('base')}>Base maestra</button>}
        {isAdmin && <button className={activeTab==='catalogo'?'tab active':'tab'} onClick={()=>setTab('catalogo')}>Catálogo de puntos de venta</button>}
        {isAdmin && <button className={activeTab==='ingresos'?'tab active':'tab'} onClick={()=>setTab('ingresos')}>Ingresos</button>}
        {isAdmin && <button className={activeTab==='egresos'?'tab active':'tab'} onClick={()=>setTab('egresos')}>Egresos</button>}
        {isAdmin && <button className={activeTab==='flujo'?'tab active':'tab'} onClick={()=>setTab('flujo')}>Flujo de caja</button>}
        {isAdmin && <button className={activeTab==='importar'?'tab active':'tab'} onClick={()=>setTab('importar')}>Importar Excel</button>}
        {isAdmin && <button className={activeTab==='usuarios'?'tab active':'tab'} onClick={()=>setTab('usuarios')}>Usuarios</button>}
        {isPOS && <button className={activeTab==='pos'?'tab active':'tab'} onClick={()=>setTab('pos')}>Mi punto de venta</button>}
        {isPuerta && <button className={activeTab==='acceso'?'tab active':'tab'} onClick={()=>setTab('acceso')}>Control de acceso</button>}
      </nav>

﻿      {isAdmin && activeTab === 'resumen' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <div>
                <h2>Resumen de control</h2>
                <p className="panel-sub">Control central: asignación, rangos, ventas y recaudación por punto de venta.</p>
              </div>
              <div className="panel-actions">
                <button className="btn" onClick={addPoint}>+ Agregar punto</button>
                <button className="btn btn-secondary" onClick={exportResumenCSV}>Descargar CSV</button>
                <button className="btn btn-secondary" onClick={pdfResumen}>Descargar PDF</button>
              </div>
            </div>

            <div className="config-grid">
              <label className="config-field">
                <span>Localidad</span>
                <input className="cell-input" value={config.localidad || ''} onChange={e=>setConfig(c=>({...c,localidad:e.target.value}))} onBlur={e=>updateConfig('localidad', e.target.value)} />
              </label>
              <label className="config-field">
                <span>Precio unitario ($)</span>
                <input className="cell-input" type="number" min="0" step="0.01" value={config.precio ?? 0} onChange={e=>setConfig(c=>({...c,precio:e.target.value}))} onBlur={e=>updateConfig('precio', e.target.value)} />
              </label>
              <label className="config-field config-wide">
                <span>Título del reporte</span>
                <input className="cell-input" value={config.titulo || ''} onChange={e=>setConfig(c=>({...c,titulo:e.target.value}))} onBlur={e=>updateConfig('titulo', e.target.value)} />
              </label>
            </div>

            <div className="table-wrap">
              <table className="table resumen-table">
                <thead>
                  <tr>
                    <th className="col-punto">Punto de venta / promotor</th>
                    <th className="col-num">Cantidad asignada</th>
                    <th className="col-rango">Rango calculado</th>
                    <th className="col-num">Talonarios (x50)</th>
                    <th className="col-num">Boletos en base</th>
                    <th className="col-num">Vendidos</th>
                    <th className="col-num">Pendientes / bodega</th>
                    <th className="col-num">Anulados</th>
                    <th className="col-num">Monto vendido ($)</th>
                    <th className="col-num">Valor asignado ($)</th>
                    <th className="col-accion">Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {pointStats.map((p, idx) => {
                    const over = !p.es_bodega && p.cantidad_asignada > 0 && p.boletosEnBase !== p.cantidad_asignada;
                    return (
                      <tr key={p.id} className={p.es_bodega ? 'row-bodega' : ''}>
                        <td>
                          <input className="cell-input" value={p.nombre} onChange={e=>{ const v=e.target.value; setPoints(prev=>prev.map((x,i)=>i===idx?{...x,nombre:v}:x)); }} onBlur={e=>updatePoint(idx,'nombre', e.target.value)} />
                        </td>
                        <td className="num">
                          <input className="cell-input num-input" type="number" min="0" step="1" value={p.cantidad_asignada} onChange={e=>{ const v=e.target.value; setPoints(prev=>prev.map((x,i)=>i===idx?{...x,cantidad_asignada:v}:x)); }} onBlur={e=>updatePoint(idx,'cantidad_asignada', e.target.value)} />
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
                    <td className="label-cell">Total asignado manual</td>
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
            <p className="note">Cambia "Cantidad asignada" y los rangos/lotes se recalculan automáticamente. Los boletos ya marcados como Vendido/Anulado conservan su estado.</p>
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>Resumen general del concierto</h2>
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
                  <tr className="row-highlight"><td>Vendidos (según base maestra)</td><td className="num strong">{summary.vendidos}</td></tr>
                  <tr><td>Anulados</td><td className="num">{summary.anulados}</td></tr>
                  <tr><td>Ingresados al Concierto</td><td className="num">{summary.ingresados}</td></tr>
                  <tr><td>Pendientes de Ingreso (vendidos)</td><td className="num">{summary.pendientesIngreso}</td></tr>
                  <tr className="row-money"><td>Recaudación Real ($)</td><td className="num strong money">${formatMoney(summary.recaudacionReal)}</td></tr>
                  <tr><td>Aforo potencial ($) sin anulados</td><td className="num money">${formatMoney(summary.aforoPotencial)}</td></tr>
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
              <h2>Base maestra (4.000 boletos)</h2>
              <div className="panel-actions">
                <button className="btn btn-secondary" onClick={exportBaseCSV}>Descargar CSV</button>
                <button className="btn btn-secondary" onClick={pdfBase}>Descargar PDF</button>
              </div>
            </div>
            <div className="scan-box"><div className="scan-row">
              <label className="scan-label">Control rápido (puerta): busca folio o token QR y marca como ingresado</label>
              <div className="scan-controls">
                <input className="cell-input scan-input" placeholder="Ejemplo: GEN-0001 o D597-4139-D" value={scanQ} onChange={e=>setScanQ(e.target.value)} onKeyDown={e=>{ if(e.key==='Enter') handleScanMark(); }} />
                <button className="btn" onClick={handleScanMark}>Marcar ingresado</button>
              </div>
              {scanMsg && <div className={`scan-msg ${scanMsg.type}`}>{scanMsg.text}</div>}
            </div></div>
            <div className="filters">
              <input className="cell-input" placeholder="Buscar folio / token / punto..." value={filter.q} onChange={e=>setFilter(f=>({...f,q:e.target.value}))} />
              <select className="cell-input" value={filter.lote} onChange={e=>setFilter(f=>({...f,lote:e.target.value}))}><option value="">Todos los puntos / lotes</option>{pointsWithRanges.map(p => <option key={p.nombre} value={p.nombre}>{p.nombre}</option>)}</select>
              <select className="cell-input" value={filter.estadoVenta} onChange={e=>setFilter(f=>({...f,estadoVenta:e.target.value}))}><option value="">Estado venta (todos)</option>{ESTADOS_VENTA.map(s => <option key={s} value={s}>{s}</option>)}</select>
              <select className="cell-input" value={filter.estadoAcceso} onChange={e=>setFilter(f=>({...f,estadoAcceso:e.target.value}))}><option value="">Estado acceso (todos)</option>{ESTADOS_ACCESO.map(s => <option key={s} value={s}>{s}</option>)}</select>
              <div className="filter-meta">Mostrando {filteredTickets.length} de {tickets.length}</div>
            </div>
            <div className="table-wrap"><table className="table base-table"><thead><tr><th>Folio</th><th>Localidad</th><th>Precio unitario</th><th>Token QR</th><th>Punto de venta / lote</th><th>Estado de venta</th><th>Estado de acceso</th><th>Hora de escaneo</th><th>Dispositivo / puerta</th></tr></thead><tbody>
              {pageItems.map(t => (
                <tr key={t.folio} className={t.estado_acceso === 'Ingresado' ? 'row-ingresado' : (t.estado_venta === 'Anulado' ? 'row-anulado' : '')}>
                  <td className="mono">{t.folio}</td><td>{t.localidad}</td><td className="num">{t.precio_unitario}</td><td className="mono">{t.token_qr}</td><td className="lote-cell" title={t.lote_punto_venta}>{t.lote_punto_venta}</td>
                  <td><select className={`cell-input status-select status-${(t.estado_venta||'').toLowerCase()}`} value={t.estado_venta} onChange={e=>updateTicket(t.folio,'estado_venta', e.target.value)}>{ESTADOS_VENTA.map(s => <option key={s} value={s}>{s}</option>)}</select></td>
                  <td><select className={`cell-input status-select acceso-${(t.estado_acceso||'').toLowerCase()}`} value={t.estado_acceso} onChange={e=>updateTicket(t.folio,'estado_acceso', e.target.value)}>{ESTADOS_ACCESO.map(s => <option key={s} value={s}>{s}</option>)}</select></td>
                  <td><input className="cell-input" placeholder="YYYY-MM-DD HH:mm:ss" value={t.hora_escaneo || ''} onChange={e=>setTickets(prev=>prev.map(x=>x.folio===t.folio?{...x,hora_escaneo:e.target.value}:x))} onBlur={e=>updateTicket(t.folio,'hora_escaneo', e.target.value)} /></td>
                  <td><input className="cell-input" placeholder="Dispositivo / Puerta" value={t.dispositivo_puerta || ''} onChange={e=>setTickets(prev=>prev.map(x=>x.folio===t.folio?{...x,dispositivo_puerta:e.target.value}:x))} onBlur={e=>updateTicket(t.folio,'dispositivo_puerta', e.target.value)} /></td>
                </tr>
              ))}
            </tbody></table></div>
            <div className="pagination"><div className="pagination-left"><button className="btn btn-secondary" disabled={pageSafe<=1} onClick={()=>setPage(p=>Math.max(1,p-1))}>Anterior</button><span>Página {pageSafe} de {totalPages}</span><button className="btn btn-secondary" disabled={pageSafe>=totalPages} onClick={()=>setPage(p=>Math.min(totalPages,p+1))}>Siguiente</button></div><div className="pagination-right"><label>Filas por página <select className="cell-input page-size" value={pageSize} onChange={e=>setPageSize(Number(e.target.value))}>{[25,50,100,200,500].map(n => <option key={n} value={n}>{n}</option>)}</select></label></div></div>
          </section>
        </main>
      )}

      {isAdmin && activeTab === 'catalogo' && (
        <main className="content"><section className="panel"><div className="panel-header row-between"><h2>Catálogo de puntos de venta (vinculado a Resumen de control)</h2><div className="panel-actions"><button className="btn btn-secondary" onClick={pdfCatalogo}>Descargar PDF</button></div></div><div className="table-wrap"><table className="table catalog-table"><thead><tr><th>#</th><th>Puntos de venta y promotores (vinculado a Resumen de control)</th></tr></thead><tbody>{catalogo.map((name, i) => (<tr key={i}><td className="num muted">{i+1}</td><td>{name}</td></tr>))}</tbody></table></div><p className="note">Este catálogo se genera automáticamente desde Resumen de control.</p></section></main>
      )}

      {isAdmin && activeTab === 'ingresos' && (
        <main className="content"><section className="panel"><div className="panel-header row-between"><h2>Ingresos (manuales)</h2><div className="panel-actions"><button className="btn" onClick={addIngreso}>+ Agregar ingreso</button><button className="btn btn-secondary" onClick={()=>exportMovimientosCSV('ingresos')}>Descargar CSV</button><button className="btn btn-secondary" onClick={()=>pdfMovimientos('ingresos')}>Descargar PDF</button></div></div>
          <div className="table-wrap"><table className="table"><thead><tr><th>Fecha</th><th>Concepto</th><th>Categoría</th><th>Método</th><th>Referencia</th><th>Monto ($)</th><th>Nota</th><th>Acción</th></tr></thead><tbody>
            {(ingresos||[]).length === 0 && (<tr><td colSpan="8" className="muted center" style={{padding:'18px'}}>No hay ingresos manuales registrados. La venta de boletos se calcula automáticamente en el flujo de caja.</td></tr>)}
            {(ingresos||[]).map(r => (<tr key={r.id}><td><input className="cell-input" type="date" value={r.fecha||''} onChange={e=>updateIngreso(r.id,'fecha',e.target.value)} /></td><td><input className="cell-input" value={r.concepto||''} onChange={e=>updateIngreso(r.id,'concepto',e.target.value)} onBlur={()=>{}} /></td><td><select className="cell-input" value={r.categoria||''} onChange={e=>updateIngreso(r.id,'categoria',e.target.value)}><option>Venta de boletos (manual)</option><option>Patrocinio</option><option>Donación</option><option>Otros ingresos</option></select></td><td><select className="cell-input" value={r.metodo||''} onChange={e=>updateIngreso(r.id,'metodo',e.target.value)}><option>Efectivo</option><option>Transferencia</option><option>Tarjeta</option><option>Otro</option></select></td><td><input className="cell-input" value={r.referencia||''} onChange={e=>updateIngreso(r.id,'referencia',e.target.value)} /></td><td><input className="cell-input num-input" type="number" step="0.01" value={r.monto} onChange={e=>updateIngreso(r.id,'monto',e.target.value)} /></td><td><input className="cell-input" value={r.nota||''} onChange={e=>updateIngreso(r.id,'nota',e.target.value)} /></td><td className="center"><button className="btn-link danger" onClick={()=>removeIngreso(r.id)}>Eliminar</button></td></tr>))}
          </tbody><tfoot><tr className="total-row"><td colSpan="5" className="label-cell">Total ingresos manuales</td><td className="num strong money">${formatMoney(totalIngresosManuales)}</td><td colSpan="2"></td></tr></tfoot></table></div>
          <p className="note">Nota: La recaudación por venta de boletos se calcula automáticamente desde la Base maestra (Vendidos x Precio).</p>
        </section></main>
      )}

      {isAdmin && activeTab === 'egresos' && (
        <main className="content"><section className="panel"><div className="panel-header row-between"><h2>Egresos / Gastos</h2><div className="panel-actions"><button className="btn" onClick={addEgreso}>+ Agregar egreso</button><button className="btn btn-secondary" onClick={()=>exportMovimientosCSV('egresos')}>Descargar CSV</button><button className="btn btn-secondary" onClick={()=>pdfMovimientos('egresos')}>Descargar PDF</button></div></div>
          <div className="table-wrap"><table className="table"><thead><tr><th>Fecha</th><th>Concepto</th><th>Categoría</th><th>Método</th><th>Referencia</th><th>Monto ($)</th><th>Nota</th><th>Acción</th></tr></thead><tbody>
            {(egresos||[]).length === 0 && (<tr><td colSpan="8" className="muted center" style={{padding:'18px'}}>No hay egresos registrados.</td></tr>)}
            {(egresos||[]).map(r => (<tr key={r.id}><td><input className="cell-input" type="date" value={r.fecha||''} onChange={e=>updateEgreso(r.id,'fecha',e.target.value)} /></td><td><input className="cell-input" value={r.concepto||''} onChange={e=>updateEgreso(r.id,'concepto',e.target.value)} /></td><td><select className="cell-input" value={r.categoria||''} onChange={e=>updateEgreso(r.id,'categoria',e.target.value)}><option>Operativo</option><option>Sonido / Producción</option><option>Publicidad</option><option>Logística</option><option>Transporte</option><option>Alimentación</option><option>Permisos</option><option>Otros gastos</option></select></td><td><select className="cell-input" value={r.metodo||''} onChange={e=>updateEgreso(r.id,'metodo',e.target.value)}><option>Efectivo</option><option>Transferencia</option><option>Tarjeta</option><option>Otro</option></select></td><td><input className="cell-input" value={r.referencia||''} onChange={e=>updateEgreso(r.id,'referencia',e.target.value)} /></td><td><input className="cell-input num-input" type="number" step="0.01" value={r.monto} onChange={e=>updateEgreso(r.id,'monto',e.target.value)} /></td><td><input className="cell-input" value={r.nota||''} onChange={e=>updateEgreso(r.id,'nota',e.target.value)} /></td><td className="center"><button className="btn-link danger" onClick={()=>removeEgreso(r.id)}>Eliminar</button></td></tr>))}
          </tbody><tfoot><tr className="total-row"><td colSpan="5" className="label-cell">Total egresos</td><td className="num strong money">${formatMoney(totalEgresos)}</td><td colSpan="2"></td></tr></tfoot></table></div>
        </section></main>
      )}

      {isAdmin && activeTab === 'flujo' && (
        <main className="content"><section className="panel report-panel" id="print-area">
          <div className="panel-header row-between"><div><h2>Flujo de caja - reporte</h2><div className="muted" style={{marginTop:4,fontSize:12}}>Generado: {nowLocalISO()} | Localidad: {config.localidad} | Precio boleto: ${formatMoney(config.precio)}</div></div><div className="panel-actions no-print"><button className="btn" onClick={pdfFlujo}>Descargar PDF</button></div></div>
          <div className="kpi-grid"><div className="kpi kpi-in"><div className="kpi-label">Total ingresos</div><div className="kpi-value">${formatMoney(totalIngresos)}</div></div><div className="kpi kpi-out"><div className="kpi-label">Total egresos</div><div className="kpi-value">${formatMoney(totalEgresos)}</div></div><div className={"kpi " + (saldoCaja >= 0 ? 'kpi-ok' : 'kpi-bad')}><div className="kpi-label">Saldo final de caja</div><div className="kpi-value">${formatMoney(saldoCaja)}</div></div></div>
          <div className="report-grid">
            <div className="report-block"><h3 className="report-subtitle">Detalle de Ingresos</h3><table className="table report-table"><thead><tr><th>Concepto</th><th className="num">Monto ($)</th></tr></thead><tbody><tr><td>Venta de boletos (automático: {summary.vendidos} vendidos x ${formatMoney(config.precio)})</td><td className="num money">${formatMoney(ingresoBoletos)}</td></tr>{(ingresos||[]).map(r => (<tr key={r.id}><td>{r.fecha ? `[${r.fecha}] ` : ''}{r.concepto || '(Sin concepto)'}{r.categoria ? `  —  ${r.categoria}` : ''}{r.referencia ? ` (${r.referencia})` : ''}</td><td className="num money">${formatMoney(r.monto)}</td></tr>))}</tbody><tfoot><tr className="total-row"><td className="label-cell">Total ingresos</td><td className="num strong money">${formatMoney(totalIngresos)}</td></tr></tfoot></table></div>
            <div className="report-block"><h3 className="report-subtitle">Detalle de Egresos</h3><table className="table report-table"><thead><tr><th>Concepto</th><th className="num">Monto ($)</th></tr></thead><tbody>{(egresos||[]).length === 0 && <tr><td colSpan="2" className="muted center">Sin egresos registrados</td></tr>}{(egresos||[]).map(r => (<tr key={r.id}><td>{r.fecha ? `[${r.fecha}] ` : ''}{r.concepto || '(Sin concepto)'}{r.categoria ? `  —  ${r.categoria}` : ''}{r.referencia ? ` (${r.referencia})` : ''}</td><td className="num money">${formatMoney(r.monto)}</td></tr>))}</tbody><tfoot><tr className="total-row"><td className="label-cell">Total egresos</td><td className="num strong money">${formatMoney(totalEgresos)}</td></tr></tfoot></table></div>
          </div>
          <div className="balance-box"><div className="balance-row"><span>Total ingresos</span><span className="money">${formatMoney(totalIngresos)}</span></div><div className="balance-row"><span>Total egresos</span><span className="money">- ${formatMoney(totalEgresos)}</span></div><div className={"balance-row balance-final " + (saldoCaja >= 0 ? 'pos' : 'neg')}><span>Saldo final de caja</span><span className="money">${formatMoney(saldoCaja)}</span></div></div>
          <p className="note no-print">El reporte en PDF se genera y se descarga automáticamente al hacer clic en "Descargar PDF".</p>
        </section></main>
      )}

      {isAdmin && activeTab === 'importar' && (
        <main className="content">
          <section className="panel import-panel">
            <div className="panel-header">
              <div>
                <h2>Importar Excel</h2>
                <p className="panel-sub">Actualiza puntos de venta, boletos y parámetros desde tu archivo vigente. Los cambios se sincronizan en todos los dispositivos.</p>
              </div>
            </div>

            <div className="import-body">
              <div className={`import-drop ${importBusy ? 'is-busy' : ''}`}>
                <div className="import-icon" aria-hidden="true">XLS</div>
                <div>
                  <label className="btn" htmlFor="excel-file-input">
                    {importBusy ? 'Leyendo archivo...' : 'Seleccionar archivo de Excel'}
                  </label>
                  <input
                    id="excel-file-input"
                    className="visually-hidden"
                    type="file"
                    accept=".xlsx,.xls,.xlsm"
                    onChange={handleExcelFileChange}
                    disabled={importBusy}
                  />
                  <p className="muted import-help">Selecciona un libro con las hojas Resumen de control y Base maestra.</p>
                </div>
              </div>

              {importPreview && (
                <div className="import-preview">
                  <h3>Vista previa: {importPreview.fileName}</h3>
                  <div className="import-stats">
                    <div className="import-stat"><span>Puntos</span><strong>{importPreview.stats.puntos}</strong></div>
                    <div className="import-stat"><span>Boletos</span><strong>{importPreview.stats.boletos}</strong></div>
                    <div className="import-stat"><span>Vendidos</span><strong>{importPreview.stats.vendidos}</strong></div>
                    <div className="import-stat"><span>Anulados</span><strong>{importPreview.stats.anulados}</strong></div>
                    <div className="import-stat"><span>Ingresados</span><strong>{importPreview.stats.ingresados}</strong></div>
                  </div>
                  {importPreview.warnings?.length > 0 && (
                    <div className="import-warnings">
                      <strong>Observaciones ({importPreview.warnings.length})</strong>
                      <ul>
                        {importPreview.warnings.slice(0, 8).map((w, i) => <li key={i}>{w}</li>)}
                        {importPreview.warnings.length > 8 && <li>Y {importPreview.warnings.length - 8} observaciones más.</li>}
                      </ul>
                    </div>
                  )}
                  <div className="import-actions">
                    <label className="import-check">
                      <input type="checkbox" checked={replaceMissing} onChange={e=>setReplaceMissing(e.target.checked)} />
                      <span>Eliminar boletos que no aparezcan en el archivo</span>
                    </label>
                    <button className="btn" onClick={handleApplyExcelImport} disabled={importBusy}>
                      {importBusy ? 'Actualizando...' : 'Aplicar actualización'}
                    </button>
                  </div>
                </div>
              )}

              {importMsg && <div className="import-msg ok">{importMsg}</div>}
              {importError && <div className="import-msg error">{importError}</div>}
            </div>

            <p className="note">El archivo original no se modifica. Solo se actualiza la información en la base de datos; los usuarios, roles y contraseñas se conservan.</p>
          </section>
        </main>
      )}

      {isAdmin && activeTab === 'usuarios' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <div>
                <h2>Usuarios y roles</h2>
                <p className="panel-sub">Crea cuentas (usuario/contraseña) y asigna rol/punto. Multi-dispositivo con sincronización en tiempo real.</p>
              </div>
            </div>
            <NewUserForm points={points} onCreate={createUserAccount} />
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Usuario</th><th>Nombre</th><th>Rol</th><th>Punto asignado</th><th>Activo</th><th>Acciones</th></tr></thead>
                <tbody>
                  {(profiles||[]).map(u => (
                    <tr key={u.id} className={u.active === false ? 'row-anulado' : ''}>
                      <td className="mono">{u.username || u.id.slice(0,8)}</td>
                      <td><input className="cell-input" value={u.name || ''} onChange={e=>setProfiles(prev=>prev.map(x=>x.id===u.id?{...x,name:e.target.value}:x))} onBlur={e=>updateProfileRow(u.id,{name:e.target.value})} /></td>
                      <td>
                        <select className="cell-input" value={u.role || 'puntoventa'} onChange={e=>updateProfileRow(u.id,{role:e.target.value, point_name: e.target.value==='puntoventa'? (u.point_name||'') : null})}>
                          <option value="admin">Administrador</option>
                          <option value="puntoventa">Punto de venta</option>
                          <option value="puerta">Control de puerta</option>
                        </select>
                      </td>
                      <td>
                        {u.role === 'puntoventa' ? (
                          <select className="cell-input" value={u.point_name || ''} onChange={e=>updateProfileRow(u.id,{point_name:e.target.value})}>
                            <option value="">(sin asignar)</option>
                            {points.filter(p=>!p.es_bodega).map(p => <option key={p.id} value={p.nombre}>{p.nombre}</option>)}
                          </select>
                        ) : <span className="muted">-</span>}
                      </td>
                      <td>{u.active ? <span className="badge-on">Activo</span> : <span className="badge-off">Inactivo</span>}</td>
                      <td><button className="btn-link danger" onClick={()=>updateProfileRow(u.id,{active: !u.active})}>{u.active ? 'Desactivar' : 'Activar'}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="note">Para crear usuarios desde la app, Supabase debe permitir registro (Auth &gt; Providers &gt; Email) y preferiblemente desactivar "Confirm email" para uso interno. Si falla, crea el usuario en Supabase Dashboard (Authentication &gt; Users &gt; Add user) y luego asigna aquí su rol/punto.</p>
          </section>
        </main>
      )}

      {isPOS && activeTab === 'pos' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between">
              <div>
                <h2>Mi punto de venta: {profile.point_name || '(sin punto asignado)'}</h2>
                <p className="panel-sub">Solo puedes ver tus boletos y marcarlos como <strong>Vendido</strong> cuando se vendan.</p>
              </div>
            </div>
            <div className="kpi-grid kpi-grid-4">
              <div className="kpi"><div className="kpi-label">Boletos asignados</div><div className="kpi-value">{myStats.total}</div></div>
              <div className="kpi kpi-in"><div className="kpi-label">Vendidos</div><div className="kpi-value">{myStats.vendidos}</div></div>
              <div className="kpi"><div className="kpi-label">Pendientes</div><div className="kpi-value">{myStats.pendientes}</div></div>
              <div className="kpi kpi-in"><div className="kpi-label">Mi recaudación</div><div className="kpi-value">${formatMoney(myStats.montoVendido)}</div></div>
            </div>
            <div className="filters">
              <input className="cell-input" placeholder="Buscar folio / token..." value={posQ} onChange={e=>setPosQ(e.target.value)} />
              <select className="cell-input" value={posFilter} onChange={e=>setPosFilter(e.target.value)}>
                <option value="todos">Todos</option><option value="pendientes">Pendientes por vender</option><option value="vendidos">Vendidos</option><option value="anulados">Anulados</option>
              </select>
              <div className="filter-meta">Mostrando {filteredMyTickets.length} de {myTickets.length}</div>
            </div>
            <div className="table-wrap">
              <table className="table base-table">
                <thead><tr><th>Folio</th><th>Localidad</th><th>Precio</th><th>Token QR</th><th>Estado venta</th><th>Acción</th></tr></thead>
                <tbody>
                  {filteredMyTickets.map(t => (
                    <tr key={t.folio} className={t.estado_venta === 'Vendido' ? 'row-vendido' : (t.estado_venta === 'Anulado' ? 'row-anulado' : '')}>
                      <td className="mono">{t.folio}</td>
                      <td>{t.localidad}</td>
                      <td className="num money">${formatMoney(t.precio_unitario)}</td>
                      <td className="mono">{t.token_qr}</td>
                      <td><span className={`pill pill-${(t.estado_venta||'').toLowerCase()}`}>{t.estado_venta}</span></td>
                      <td>{(t.estado_venta === 'Asignado' || t.estado_venta === 'En_Bodega') ? (<button className="btn btn-sold" onClick={()=>markSoldByPOS(t.folio)}>Marcar vendido</button>) : t.estado_venta === 'Vendido' ? (<span className="muted">Vendido</span>) : (<span className="muted">Anulado</span>)}</td>
                    </tr>
                  ))}
                  {filteredMyTickets.length === 0 && (<tr><td colSpan="6" className="muted center" style={{padding:'18px'}}>No hay boletos para mostrar.</td></tr>)}
                </tbody>
              </table>
            </div>
            <p className="note">Solo tu punto puede actualizar estos boletos. La acción disponible es marcar como vendido (no se puede revertir desde este rol).</p>
          </section>
        </main>
      )}

      {isPuerta && activeTab === 'acceso' && (
        <main className="content">
          <section className="panel">
            <div className="panel-header row-between"><h2>Control de acceso (puerta)</h2><div className="panel-actions"><span className="muted">Ingresados: {summary.ingresados} / Vendidos: {summary.vendidos}</span></div></div>
            <div className="scan-box"><div className="scan-row">
              <label className="scan-label">Busca folio o token QR y marca como ingresado</label>
              <div className="scan-controls">
                <input className="cell-input scan-input" placeholder="Ejemplo: GEN-0001 o D597-4139-D" value={scanQ} onChange={e=>setScanQ(e.target.value)} onKeyDown={e=>{ if(e.key==='Enter') handleScanMark(); }} />
                <button className="btn" onClick={handleScanMark}>Marcar ingresado</button>
              </div>
              {scanMsg && <div className={`scan-msg ${scanMsg.type}`}>{scanMsg.text}</div>}
            </div></div>
            <div className="filters">
              <input className="cell-input" placeholder="Buscar folio / token / punto..." value={filter.q} onChange={e=>setFilter(f=>({...f,q:e.target.value}))} />
              <select className="cell-input" value={filter.estadoAcceso} onChange={e=>setFilter(f=>({...f,estadoAcceso:e.target.value}))}><option value="">Estado acceso (todos)</option>{ESTADOS_ACCESO.map(s => <option key={s} value={s}>{s}</option>)}</select>
              <div className="filter-meta">Mostrando {filteredTickets.length} de {tickets.length}</div>
            </div>
            <div className="table-wrap"><table className="table base-table"><thead><tr><th>Folio</th><th>Token QR</th><th>Punto/Lote</th><th>Estado venta</th><th>Estado acceso</th><th>Hora escaneo</th><th>Dispositivo/Puerta</th></tr></thead><tbody>
              {pageItems.map(t => (
                <tr key={t.folio} className={t.estado_acceso === 'Ingresado' ? 'row-ingresado' : (t.estado_venta === 'Anulado' ? 'row-anulado' : '')}>
                  <td className="mono">{t.folio}</td><td className="mono">{t.token_qr}</td><td className="lote-cell" title={t.lote_punto_venta}>{t.lote_punto_venta}</td>
                  <td><span className={`pill pill-${(t.estado_venta||'').toLowerCase()}`}>{t.estado_venta}</span></td>
                  <td><select className={`cell-input status-select acceso-${(t.estado_acceso||'').toLowerCase()}`} value={t.estado_acceso} onChange={e=>updateTicket(t.folio,'estado_acceso', e.target.value)}>{ESTADOS_ACCESO.map(s => <option key={s} value={s}>{s}</option>)}</select></td>
                  <td><input className="cell-input" placeholder="YYYY-MM-DD HH:mm:ss" value={t.hora_escaneo || ''} onChange={e=>setTickets(prev=>prev.map(x=>x.folio===t.folio?{...x,hora_escaneo:e.target.value}:x))} onBlur={e=>updateTicket(t.folio,'hora_escaneo', e.target.value)} /></td>
                  <td><input className="cell-input" placeholder="Dispositivo / Puerta" value={t.dispositivo_puerta || ''} onChange={e=>setTickets(prev=>prev.map(x=>x.folio===t.folio?{...x,dispositivo_puerta:e.target.value}:x))} onBlur={e=>updateTicket(t.folio,'dispositivo_puerta', e.target.value)} /></td>
                </tr>
              ))}
            </tbody></table></div>
            <div className="pagination"><div className="pagination-left"><button className="btn btn-secondary" disabled={pageSafe<=1} onClick={()=>setPage(p=>Math.max(1,p-1))}>Anterior</button><span>Página {pageSafe} de {totalPages}</span><button className="btn btn-secondary" disabled={pageSafe>=totalPages} onClick={()=>setPage(p=>Math.min(totalPages,p+1))}>Siguiente</button></div><div className="pagination-right"><label>Filas por página <select className="cell-input page-size" value={pageSize} onChange={e=>setPageSize(Number(e.target.value))}>{[25,50,100,200,500].map(n => <option key={n} value={n}>{n}</option>)}</select></label></div></div>
            <p className="note">Rol Puerta: solo control de acceso. No puede modificar ventas, precios ni finanzas.</p>
          </section>
        </main>
      )}

      <footer className="footer no-print"><span>Datos sincronizados con Supabase - CONCIERTO IFAD</span><span>Sesión: {profile.username || emailToUsername(session.user?.email)} ({roleLabel(profile.role)})</span></footer>
    </div>
  );
}

function NewUserForm({ points, onCreate }) {
  const [form, setForm] = useState({ username: '', password: '', name: '', role: 'puntoventa', point_name: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  async function submit(e) {
    e.preventDefault(); setBusy(true); setErr(''); setMsg('');
    try { await onCreate(form); setMsg(`Usuario ${form.username} creado.`); setForm({ username: '', password: '', name: '', role: 'puntoventa', point_name: '' }); }
    catch (e2) { setErr(e2.message || String(e2)); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="new-user-form">
      <div className="new-user-grid">
        <label className="config-field"><span>Usuario</span><input className="cell-input" value={form.username} onChange={e=>setForm(f=>({...f,username:e.target.value}))} placeholder="ej: pv1" /></label>
        <label className="config-field"><span>Contraseña</span><input className="cell-input" type="text" value={form.password} onChange={e=>setForm(f=>({...f,password:e.target.value}))} placeholder="mínimo 6 caracteres" /></label>
        <label className="config-field"><span>Nombre</span><input className="cell-input" value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))} placeholder="Nombre visible" /></label>
        <label className="config-field"><span>Rol</span><select className="cell-input" value={form.role} onChange={e=>setForm(f=>({...f,role:e.target.value}))}><option value="admin">Administrador</option><option value="puntoventa">Punto de venta</option><option value="puerta">Control de puerta</option></select></label>
        <label className="config-field"><span>Punto (si aplica)</span><select className="cell-input" value={form.point_name} onChange={e=>setForm(f=>({...f,point_name:e.target.value}))} disabled={form.role!=='puntoventa'}><option value="">(sin asignar)</option>{points.filter(p=>!p.es_bodega).map(p => <option key={p.id} value={p.nombre}>{p.nombre}</option>)}</select></label>
        <div className="config-field" style={{alignSelf:'end'}}><button className="btn" type="submit" disabled={busy}>{busy ? 'Creando...' : 'Crear usuario'}</button></div>
      </div>
      {msg && <div className="scan-msg ok">{msg}</div>}
      {err && <div className="scan-msg error">{err}</div>}
    </form>
  );
}


