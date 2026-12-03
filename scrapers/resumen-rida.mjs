// resumen-rida.mjs — Resumen de cuenta corriente de RIDA / Todo Repuestos: lo que RIDA dice que le debés (una vez por día).
// Login de scrapers/rida.mjs → token. GET /api/portal/cuenta → { cliente: { saldo_cc, … }, facturas_pendientes, movimientos, pagos, … }.
// Se guarda en resumenes_proveedor: saldo_cc de la cabecera y las facturas pendientes (sin CUIT ni razón social).
import { correrResumen } from './lib/db.mjs';
import { esPrincipal } from './lib/sesion.mjs';
import { api, iniciarSesion } from './rida.mjs';

const plata = v => Math.round((Number(v) || 0) * 100) / 100;
const dia = v => (v ? String(v).slice(0, 10) : null);
const primero = (o, ...cs) => cs.map(c => o?.[c]).find(v => v != null && v !== '');

/** facturas_pendientes → {tipo, numero, comprobante, fecha, total, saldo, vence} (nombres de campo tolerantes: no se conocen de antemano). */
export function resumenDeCuenta(r) {
  const saldo = Number(r?.cliente?.saldo_cc);
  if (!r?.cliente || r.cliente.saldo_cc == null || r.cliente.saldo_cc === '' || !Number.isFinite(saldo)) {
    throw new Error(`cuenta: la respuesta no trae cliente.saldo_cc (claves: ${Object.keys(r ?? {}).join(', ')})`);
  }
  const lista = Array.isArray(r.facturas_pendientes) ? r.facturas_pendientes : [];
  const detalle = lista.map(f => {
    const tipo = String(primero(f, 'tipo', 'tipo_comprobante', 'clase') ?? '').trim() || null;
    const numero = String(primero(f, 'numero', 'nro', 'nro_comprobante', 'comprobante_numero') ?? '').trim() || null;
    const total = plata(primero(f, 'total', 'importe', 'monto'));
    return { tipo: tipo?.toUpperCase() ?? null, numero, comprobante: String(primero(f, 'comprobante') ?? [tipo, numero].filter(Boolean).join(' ')).trim(),
      fecha: dia(primero(f, 'fecha', 'fecha_emision', 'created_at')), vence: dia(primero(f, 'vence', 'vencimiento', 'fecha_vencimiento')),
      total, saldo: plata(primero(f, 'saldo', 'pendiente', 'saldo_pendiente') ?? total) };
  });
  return { saldo: plata(saldo), detalle,
    datos: { facturas_pendientes: lista.length, suma_detalle: plata(detalle.reduce((s, x) => s + x.saldo, 0)),
      ...(lista.length ? { campos_factura: Object.keys(lista[0]).join(',') } : {}) } };
}

async function leer() {
  const r = resumenDeCuenta(await api('cuenta', { token: await iniciarSesion() }));
  if (r.detalle.length && Math.abs(r.datos.suma_detalle - r.saldo) >= 1) console.warn('[resumen rida] la suma de las facturas no da el saldo de la cabecera');
  return r;
}

if (esPrincipal(import.meta.url)) await correrResumen('rida', leer);
