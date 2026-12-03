// gestion/inicio-calc.js — Cálculos de la pestaña Inicio (puros y testeables): comparaciones, ticket promedio,
// ventas por día, tops y resumen de robots. Las filas de ventas vienen de libro_resumen (una por día, sin anuladas).

const n = v => Number(v) || 0;
const pad = k => String(k).padStart(2, '0');
const aDia = s => new Date(`${String(s).slice(0, 10)}T12:00:00`);   // mediodía: ningún huso cambia el día
const aISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plata = v => Math.round(n(v) * 100) / 100;

/** "YYYY-MM-DD" menos (o más, si es negativo) `k` días. */
export function restarDias(iso, k) {
  const d = aDia(iso); d.setDate(d.getDate() - k); return aISO(d);
}

/** Días de `desde` a `hasta` (positivo si `hasta` es después). */
export const diasEntre = (desde, hasta) => Math.round((aDia(hasta) - aDia(desde)) / 864e5);

/**
 * Cuánto cambió `actual` contra `anterior`, en %.
 * Sin base de comparación (anterior en 0) no hay % posible: 'nuevo' si hoy hay algo, 'sin-dato' si no hay nada en ninguno.
 * @returns {{ tipo: 'sube'|'baja'|'igual'|'nuevo'|'sin-dato', pct: number|null }}
 */
export function variacion(actual, anterior) {
  const a = n(actual), b = n(anterior);
  if (!b) return { tipo: a ? 'nuevo' : 'sin-dato', pct: null };
  const pct = Math.round(((a - b) / Math.abs(b)) * 100);
  return { tipo: pct > 0 ? 'sube' : pct < 0 ? 'baja' : 'igual', pct };
}

/** "▲ 12%", "▼ 5%", "= igual", "▲ nuevo" o "" si no hay nada que comparar. */
export function textoVariacion(v) {
  if (v.tipo === 'sube') return `▲ ${v.pct}%`;
  if (v.tipo === 'baja') return `▼ ${-v.pct}%`;
  if (v.tipo === 'igual') return '= igual';
  return v.tipo === 'nuevo' ? '▲ nuevo' : '';
}

/** Ticket promedio = total / cantidad de ventas (0 si no hubo ventas). */
export const ticketPromedio = (total, cantidad) => (n(cantidad) > 0 ? plata(n(total) / n(cantidad)) : 0);

const delDia = (filas, dia) => (Array.isArray(filas) ? filas : []).find(f => String(f.periodo).slice(0, 10) === dia) ?? {};

/**
 * Hoy contra el mismo día de la semana pasada: ventas, ganancia, cantidad de ventas y ticket promedio.
 * @returns {Record<'ventas'|'ganancia'|'cantidad'|'ticket', { valor: number, anterior: number, v: ReturnType<typeof variacion> }>}
 */
export function resumenHoy(filas, hoy) {
  const h = delDia(filas, hoy), p = delDia(filas, restarDias(hoy, 7));
  const par = (valor, anterior) => ({ valor, anterior, v: variacion(valor, anterior) });
  return {
    ventas: par(n(h.ventas), n(p.ventas)),
    ganancia: par(n(h.ganancia), n(p.ganancia)),
    cantidad: par(n(h.cant_ventas), n(p.cant_ventas)),
    ticket: par(ticketPromedio(h.ventas, h.cant_ventas), ticketPromedio(p.ventas, p.cant_ventas)),
  };
}

/** Total vendido de cada uno de los últimos `dias` días hasta `hasta` (inclusive), del más viejo al más nuevo; los días sin ventas valen 0. */
export function ventasPorDia(filas, hasta, dias = 30) {
  const porDia = new Map((Array.isArray(filas) ? filas : []).map(f => [String(f.periodo).slice(0, 10), n(f.ventas)]));
  return Array.from({ length: dias }, (_, i) => { const fecha = restarDias(hasta, dias - 1 - i); return { fecha, total: porDia.get(fecha) ?? 0 }; });
}

/** Últimos 30 días por día, con el total contra los 30 días anteriores. `filas` tiene que cubrir los 60 días. */
export function ultimos30(filas, hoy, dias = 30) {
  const serie = ventasPorDia(filas, hoy, dias);
  const total = plata(serie.reduce((s, d) => s + d.total, 0));
  const anterior = plata(ventasPorDia(filas, restarDias(hoy, dias), dias).reduce((s, d) => s + d.total, 0));
  return { serie, total, anterior, v: variacion(total, anterior), max: Math.max(0, ...serie.map(d => d.total)) };
}

/**
 * Medios de pago del día para la caja de Inicio. `filas` = caja_del_dia (una por medio: lo vendido más lo cobrado);
 * débito y crédito van juntos; el fiado es lo vendido a cuenta corriente hoy (no entra plata).
 */
export function cajaPorMedio(filas, fiadoHoy) {
  const lista = Array.isArray(filas) ? filas : [];
  const suma = (...medios) => plata(lista.filter(f => medios.includes(f.medio)).reduce((s, f) => s + n(f.ventas) + n(f.cobros), 0));
  return [
    { clave: 'efectivo', texto: 'Efectivo', monto: suma('efectivo') },
    { clave: 'transferencia', texto: 'Transferencia', monto: suma('transferencia') },
    { clave: 'tarjeta', texto: 'Débito y crédito', monto: suma('debito', 'credito') },
    { clave: 'fiado', texto: 'Fiado (a cobrar)', monto: plata(fiadoHoy) },
  ];
}

/**
 * Artículos que más ganancia dejaron: suma (precio − costo) × cantidad por artículo. Los renglones sin costo no cuentan
 * (su ganancia no se conoce). @returns {{ clave: string, descripcion: string, cantidad: number, ganancia: number }[]}
 */
export function topArticulos(items, limite = 5) {
  const m = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (it.costo_unit == null) continue;
    const clave = String(it.codigo || it.descripcion || '').trim().toLowerCase();
    if (!clave) continue;
    const a = m.get(clave) ?? { clave, descripcion: it.descripcion || it.codigo, cantidad: 0, ganancia: 0 };
    a.cantidad += n(it.cantidad);
    a.ganancia += (n(it.precio_unit) - n(it.costo_unit)) * n(it.cantidad);
    m.set(clave, a);
  }
  return [...m.values()].map(a => ({ ...a, ganancia: plata(a.ganancia) })).sort((a, b) => b.ganancia - a.ganancia).slice(0, limite);
}

/** Fiado: total a cobrar y los que más deben. `clientes` = clientes_resumen (saldo > 0 es deuda). */
export function resumenFiado(clientes, limite = 5) {
  const deben = (Array.isArray(clientes) ? clientes : []).filter(c => n(c.saldo) > 0).sort((a, b) => n(b.saldo) - n(a.saldo));
  return { total: plata(deben.reduce((s, c) => s + n(c.saldo), 0)), cantidad: deben.length, top: deben.slice(0, limite) };
}

/**
 * Desde cuándo debe un cliente: la fecha del fiado más viejo que todavía no cubrió con lo que pagó. Lo pagado cancela
 * primero lo más viejo, así que se suma desde el fiado más nuevo hasta cubrir el saldo.
 * @param {{ total: number, created_at: string }[]} fiados  ventas a cuenta corriente del cliente
 * @param {number} saldo  lo que debe hoy
 */
export function fiadoMasViejo(fiados, saldo) {
  let resto = n(saldo), desde = null;
  for (const f of [...(Array.isArray(fiados) ? fiados : [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))) {
    if (resto <= 0) break;
    desde = f.created_at; resto -= n(f.total);
  }
  return desde;
}

/** Deuda con proveedores (cc_proveedores): total, lo vencido y los 5 a los que más se debe. */
export function resumenDeuda(filas, limite = 5) {
  const deben = (Array.isArray(filas) ? filas : []).filter(f => n(f.saldo) > 0).sort((a, b) => n(b.saldo) - n(a.saldo));
  const vencidoDe = f => n(f.vencido_30) + n(f.vencido_60) + n(f.vencido_mas);
  return {
    total: plata(deben.reduce((s, f) => s + n(f.saldo), 0)),
    vencido: plata(deben.reduce((s, f) => s + vencidoDe(f), 0)),
    top: deben.slice(0, limite).map(f => ({ ...f, vencido: plata(vencidoDe(f)) })),
  };
}

/**
 * Robots de precios: cuántos de los proveedores activos actualizaron hoy y cuáles fallaron.
 * @param {{ slug: string, nombre?: string }[]} activos  proveedores con robot
 * @param {{ distribuidor: string, inicio: string, fin?: string|null, ok: boolean|null }[]} corridasHoy
 * @returns {{ activos: number, actualizaron: number, fallaron: string[] }}  fallaron = el último intento terminado de hoy falló
 */
export function resumenRobots(activos, corridasHoy) {
  const lista = Array.isArray(activos) ? activos : [];
  const porRobot = new Map();
  for (const r of Array.isArray(corridasHoy) ? corridasHoy : []) (porRobot.get(r.distribuidor) ?? porRobot.set(r.distribuidor, []).get(r.distribuidor)).push(r);
  let actualizaron = 0; const fallaron = [];
  for (const p of lista) {
    const runs = (porRobot.get(p.slug) ?? []).sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)));
    if (runs.some(r => r.ok === true)) actualizaron++;
    const ultima = runs.find(r => r.ok != null);   // las que siguen corriendo (ok null) no son un error
    if (ultima?.ok === false) fallaron.push(p.nombre || p.slug);
  }
  return { activos: lista.length, actualizaron, fallaron };
}
