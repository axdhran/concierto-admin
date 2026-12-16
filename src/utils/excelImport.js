import * as XLSX from 'xlsx';
import { supabase } from './supabase.js';

const norm = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const keyOf = (value) => norm(value).replace(/[^a-z0-9]/g, '');

function matrixFromSheet(sheet) {
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
}

function findSheet(workbook, candidates) {
  const wanted = candidates.map(keyOf);
  const name = workbook.SheetNames.find((s) => wanted.includes(keyOf(s)));
  if (!name) throw new Error('No encontré una hoja requerida. El archivo debe incluir "Resumen de control" y "Base maestra".');
  return workbook.Sheets[name];
}

function findParamValue(matrix, labelToken) {
  const token = keyOf(labelToken);
  for (const row of matrix) {
    for (let c = 0; c < row.length - 1; c += 1) {
      if (keyOf(row[c]).includes(token)) return row[c + 1];
    }
  }
  return null;
}

function parseConfig(matrix) {
  const titulo = matrix[1]?.[1] || matrix[0]?.[0] || 'SISTEMA MAESTRO DE CONTROL DE ENTRADAS';
  const subtitulo = matrix[2]?.[1] || '';
  const localidad = String(findParamValue(matrix, 'Localidad Unica') || 'General').trim();
  const precio = Number(findParamValue(matrix, 'Precio Unico por Boleto')) || 5;
  return {
    id: 1,
    titulo: String(titulo).trim(),
    subtitulo: String(subtitulo).trim(),
    localidad,
    precio,
  };
}

function parsePoints(matrix) {
  let headerRow = -1;
  let nameIndex = -1;
  let qtyIndex = -1;
  for (let r = 0; r < matrix.length; r += 1) {
    const keys = matrix[r].map(keyOf);
    const n = keys.findIndex((k) => k.includes('puntodeventapromotor'));
    const q = keys.findIndex((k) => k.includes('cantidadasignada'));
    if (n >= 0 && q >= 0) {
      headerRow = r;
      nameIndex = n;
      qtyIndex = q;
      break;
    }
  }
  if (headerRow < 0) throw new Error('No encontré la tabla de puntos de venta en Resumen de control.');

  const points = [];
  for (let r = headerRow + 1; r < matrix.length; r += 1) {
    const row = matrix[r] || [];
    const nombre = String(row[nameIndex] ?? '').trim();
    if (!nombre) continue;
    if (keyOf(nombre).includes('totalasignadomanual')) break;
    const cantidad = Math.max(0, Number(row[qtyIndex]) || 0);
    points.push({
      id: points.length + 1,
      nombre,
      cantidad_asignada: Math.round(cantidad),
      es_bodega: /bodega/i.test(nombre),
      orden: points.length + 1,
    });
  }
  if (!points.length) throw new Error('La hoja Resumen de control no tiene puntos de venta para importar.');
  return points;
}

const ventaMap = {
 enbodega: 'En_Bodega',
 asignado: 'Asignado',
 vendido: 'Vendido',
 anulado: 'Anulado',
};
const accesoMap = {
 pendiente: 'Pendiente',
 ingresado: 'Ingresado',
};

function parseTickets(matrix, config, warnings) {
  let headerRow = -1;
  let headers = [];
  for (let r = 0; r < Math.min(matrix.length, 20); r += 1) {
    const keys = (matrix[r] || []).map(keyOf);
    if (keys.includes('folio') && keys.includes('tokenqr')) {
      headerRow = r;
      headers = keys;
      break;
    }
  }
  if (headerRow < 0) throw new Error('No encontré los encabezados de Base maestra.');

  const get = (row, key) => {
    const idx = headers.indexOf(key);
    return idx >= 0 ? row[idx] : '';
  };
  const usedTokens = new Set();
  const tickets = [];

  for (let r = headerRow + 1; r < matrix.length; r += 1) {
    const row = matrix[r] || [];
    const folio = String(get(row, 'folio') ?? '').trim();
    if (!folio) continue;
    let token = String(get(row, 'tokenqr') ?? '').trim();
    if (!token) {
      token = `QR-${folio}`;
      warnings.push(`Folio ${folio} sin token QR; se generó ${token}.`);
    }
    if (usedTokens.has(token)) {
      const base = token;
      let n = 2;
      while (usedTokens.has(`${base}-${n}`)) n += 1;
      token = `${base}-${n}`;
      warnings.push(`Token QR duplicado ${base}; se renombró a ${token}.`);
    }
    usedTokens.add(token);

    const numero = String(folio).match(/\d+/g)?.pop();
    const estadoVentaRaw = keyOf(get(row, 'estadoventa'));
    const estadoAccesoRaw = keyOf(get(row, 'estadoacceso'));
    const estado_venta = ventaMap[estadoVentaRaw] || 'En_Bodega';
    const estado_acceso = accesoMap[estadoAccesoRaw] || 'Pendiente';
    if (!ventaMap[estadoVentaRaw]) warnings.push(`Folio ${folio}: estado de venta "${get(row, 'estadoventa')}" no válido; se usó En_Bodega.`);
    if (!accesoMap[estadoAccesoRaw]) warnings.push(`Folio ${folio}: estado de acceso "${get(row, 'estadoacceso')}" no válido; se usó Pendiente.`);

    const horaRaw = get(row, 'horaescaneo');
    const hora_escaneo = horaRaw instanceof Date ? horaRaw.toISOString() : String(horaRaw || '').trim() || null;

    tickets.push({
      folio,
      folio_num: Number(numero) || tickets.length + 1,
      localidad: String(get(row, 'localidad') || config.localidad).trim(),
      precio_unitario: Number(get(row, 'preciounitario')) || config.precio,
      token_qr: token,
      lote_punto_venta: String(get(row, 'lotepuntoventa') || '').trim(),
      estado_venta,
      estado_acceso,
      hora_escaneo,
      dispositivo_puerta: String(get(row, 'dispositivopuerta') || '').trim() || null,
    });
  }
  if (!tickets.length) throw new Error('La hoja Base maestra no tiene boletos para importar.');
  return tickets;
}

export async function parseExcelFile(file) {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const warnings = [];

  const resumen = matrixFromSheet(findSheet(workbook, ['Resumen_Control', 'Resumen Control']));
  const base = matrixFromSheet(findSheet(workbook, ['Base_Maestra', 'Base Maestra']));

  const config = parseConfig(resumen);
  const points = parsePoints(resumen);
  const tickets = parseTickets(base, config, warnings);

  return {
    fileName: file.name,
    config,
    points,
    tickets,
    warnings,
    stats: {
      puntos: points.length,
      boletos: tickets.length,
      vendidos: tickets.filter((t) => t.estado_venta === 'Vendido').length,
      anulados: tickets.filter((t) => t.estado_venta === 'Anulado').length,
      ingresados: tickets.filter((t) => t.estado_acceso === 'Ingresado').length,
    },
  };
}

function chunks(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function fetchAllFolios() {
  const all = [];
  const size = 1000;
  let from = 0;
  while (true) {
    const { data, error } = await supabase.from('tickets').select('folio').range(from, from + size - 1);
    if (error) throw error;
    const rows = data || [];
    all.push(...rows.map((r) => r.folio));
    if (rows.length < size) break;
    from += size;
  }
  return all;
}

export async function applyExcelImport(data, { replaceMissing = false, onProgress } = {}) {
  const report = (msg) => onProgress?.(msg);

  report('Actualizando configuración...');
  const { error: cfgError } = await supabase.from('config').upsert(data.config);
  if (cfgError) throw cfgError;

  report('Actualizando puntos de venta...');
  const pointIds = data.points.map((p) => p.id);
  if (pointIds.length) {
    const { error: delPointsError } = await supabase
      .from('points')
      .delete()
      .not('id', 'in', `(${pointIds.join(',')})`);
    if (delPointsError) throw delPointsError;
  }
  for (const batch of chunks(data.points, 200)) {
    const { error } = await supabase.from('points').upsert(batch);
    if (error) throw error;
  }

  report('Actualizando boletos...');
  for (const [index, batch] of chunks(data.tickets, 400).entries()) {
    const { error } = await supabase.from('tickets').upsert(batch, { onConflict: 'folio' });
    if (error) throw error;
    report(`Boletos: ${Math.min((index + 1) * 400, data.tickets.length)} de ${data.tickets.length}`);
  }

  if (replaceMissing) {
    report('Eliminando boletos que no están en el archivo...');
    const incoming = new Set(data.tickets.map((t) => t.folio));
    const existing = await fetchAllFolios();
    const missing = existing.filter((folio) => !incoming.has(folio));
    for (const batch of chunks(missing, 200)) {
      const { error } = await supabase.from('tickets').delete().in('folio', batch);
      if (error) throw error;
    }
  }

  return { ok: true, stats: data.stats };
}
