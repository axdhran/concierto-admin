export const ESTADOS_VENTA = ['En_Bodega', 'Asignado', 'Vendido', 'Anulado'];
export const ESTADOS_ACCESO = ['Pendiente', 'Ingresado'];

export function padFolio(n, prefix = 'GEN') {
  return prefix + '-' + String(n).padStart(4, '0');
}

export function computeRanges(points) {
  let cumulative = 0;
  return points.map((p) => {
    const qty = Number(p.cantidad_asignada) || 0;
    const start = cumulative + 1;
    const end = cumulative + qty;
    cumulative = end;
    const rango = qty > 0
      ? `${padFolio(start)} a ${padFolio(end)}`
      : 'Sin asignar';
    const talonarios = qty / 50;
    return { ...p, cantidad_asignada: qty, rango, talonarios, inicio: start, fin: end };
  });
}

export function totalAsignado(points) {
  return points.reduce((s, p) => s + (Number(p.cantidad_asignada) || 0), 0);
}

export function computePointStats(pointsWithRanges, tickets, precio) {
  const byLote = new Map();
  for (const t of tickets) {
    const k = t.lote_punto_venta || '';
    if (!byLote.has(k)) byLote.set(k, []);
    byLote.get(k).push(t);
  }
  return pointsWithRanges.map((p) => {
    const list = byLote.get(p.nombre) || [];
    const boletosEnBase = list.length;
    const vendidos = list.filter(t => t.estado_venta === 'Vendido').length;
    const anulados = list.filter(t => t.estado_venta === 'Anulado').length;
    const pendientesBodega = list.filter(t => t.estado_venta === 'En_Bodega' || t.estado_venta === 'Asignado').length;
    const montoVendido = vendidos * precio;
    const valorAsignado = (Number(p.cantidad_asignada) || 0) * precio;
    return { ...p, boletosEnBase, vendidos, pendientesBodega, anulados, montoVendido, valorAsignado };
  });
}

export function computeGeneralSummary(tickets, precio, localidad) {
  const totalEmitidos = tickets.length;
  const enBodega = tickets.filter(t => t.estado_venta === 'En_Bodega').length;
  const asignados = tickets.filter(t => t.estado_venta === 'Asignado').length;
  const vendidos = tickets.filter(t => t.estado_venta === 'Vendido').length;
  const anulados = tickets.filter(t => t.estado_venta === 'Anulado').length;
  const ingresados = tickets.filter(t => t.estado_acceso === 'Ingresado').length;
  const pendientesIngreso = vendidos - ingresados;
  const recaudacionReal = vendidos * precio;
  const aforoPotencial = (totalEmitidos - anulados) * precio;
  return {
    localidad,
    totalEmitidos,
    enBodega,
    asignados,
    vendidos,
    anulados,
    ingresados,
    pendientesIngreso,
    recaudacionReal,
    aforoPotencial,
  };
}

export function assignLotes(pointsWithRanges, tickets, { preserveManual = true } = {}) {
  // pointsWithRanges must have inicio/fin/nombre/es_bodega
  const ranges = pointsWithRanges.map(p => ({
    inicio: p.inicio, fin: p.fin, nombre: p.nombre, es_bodega: !!p.es_bodega
  }));
  return tickets.map((t) => {
    const n = t.folio_num;
    let lote = t.lote_punto_venta;
    let esBodega = false;
    for (const r of ranges) {
      if (r.fin >= r.inicio && n >= r.inicio && n <= r.fin) {
        lote = r.nombre;
        esBodega = r.es_bodega;
        break;
      }
    }
    let estado_venta = t.estado_venta;
    if (preserveManual) {
      // preserve Vendido/Anulado; otherwise set default based on lote
      if (estado_venta !== 'Vendido' && estado_venta !== 'Anulado') {
        estado_venta = esBodega ? 'En_Bodega' : 'Asignado';
      }
    } else {
      estado_venta = esBodega ? 'En_Bodega' : 'Asignado';
    }
    return { ...t, lote_punto_venta: lote, estado_venta };
  });
}

export function formatMoney(n) {
  const num = Number(n) || 0;
  return num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

export function formatDateTime(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  try { return new Date(v).toLocaleString('es-SV'); } catch { return String(v); }
}

export function nowLocalISO() {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function todayISO() {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function uid() {
  return 'id_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function sumBy(list, key) {
  return (list || []).reduce((s, item) => s + (Number(item[key]) || 0), 0);
}

export function groupSum(list, groupKey, amountKey) {
  const map = new Map();
  for (const item of list || []) {
    const k = (item[groupKey] || 'Sin categoría').trim() || 'Sin categoría';
    map.set(k, (map.get(k) || 0) + (Number(item[amountKey]) || 0));
  }
  return Array.from(map.entries()).map(([name, total]) => ({ name, total })).sort((a,b)=>b.total-a.total);
}
