// gestion/cuentas-calc.js — Cuenta corriente de proveedores (puro y testeable): repartir un pago entre remitos,
// ordenar la lista, días vencidos, el resumen para WhatsApp y la comparación con el resumen del proveedor.
// Los saldos los calcula la base (docs/gestion-v18.sql).

const n = v => Number(v) || 0;
const centavos = v => Math.round(n(v) * 100);
const pesos = c => c / 100;

/**
 * Reparte un pago entre remitos impagos, del más viejo al más nuevo (misma fecha: el de número más chico).
 * @param {number} monto  lo que se paga
 * @param {{id: number, fecha: string, pendiente: number}[]} remitos  los remitos a los que se puede aplicar
 * @returns {{ aplicaciones: {recepcion_id: number, monto: number}[], aCuenta: number }}  lo que sobra queda "a cuenta"
 */
export function repartirPago(monto, remitos) {
  let queda = Math.max(0, centavos(monto));
  const aplicaciones = [];
  const ordenados = [...remitos].filter(r => centavos(r.pendiente) > 0)
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || a.id - b.id);
  for (const r of ordenados) {
    if (queda <= 0) break;
    const m = Math.min(queda, centavos(r.pendiente));
    aplicaciones.push({ recepcion_id: r.id, monto: pesos(m) });
    queda -= m;
  }
  return { aplicaciones, aCuenta: pesos(queda) };
}

/** Primero los proveedores con saldo (de mayor a menor deuda; los saldos a favor después), luego el resto por nombre. */
export function ordenarCuentas(filas) {
  return [...filas].sort((a, b) => (n(b.saldo) !== 0) - (n(a.saldo) !== 0) || n(b.saldo) - n(a.saldo)
    || String(a.nombre).localeCompare(String(b.nombre), 'es'));
}

/** Lo que se les debe a todos (un proveedor con saldo a favor no achica la deuda con los otros). */
export const totalAdeudado = filas => pesos(filas.reduce((s, f) => s + Math.max(0, centavos(f.saldo)), 0));

const aDia = s => new Date(`${String(s).slice(0, 10)}T12:00:00`);
/** Días que pasaron desde el vencimiento (0 o negativo = todavía no venció; sin vencimiento = null). */
export function diasVencido(vence, hoy) {
  if (!vence) return null;
  return Math.round((aDia(hoy) - aDia(vence)) / 864e5);
}

const fechaLarga = iso => { const [a, m, d] = String(iso).slice(0, 10).split('-'); return `${d}/${m}/${a}`; };
const plata = v => `$ ${Math.round(Math.abs(n(v))).toLocaleString('es-AR')}`;

/**
 * Resumen en texto simple (sin negritas ni emojis) para mandarle al proveedor por WhatsApp.
 * @param {{negocio: string, proveedor: string, saldo: number, hoy: string,
 *          remitos: {nro_comprobante: string|null, fecha: string, pendiente: number}[]}} datos
 */
export function textoResumen({ negocio, proveedor, saldo, hoy, remitos }) {
  const lineas = [`Hola ${proveedor}, te paso el resumen de cuenta de ${negocio} al ${fechaLarga(hoy)}.`, ''];
  if (n(saldo) > 0) {
    lineas.push(`Saldo que les debemos: ${plata(saldo)}`);
    const impagos = remitos.filter(r => n(r.pendiente) > 0);
    if (impagos.length) {
      lineas.push('', 'Remitos sin pagar:');
      for (const r of impagos) {
        lineas.push(`- ${r.nro_comprobante ? `Nº ${r.nro_comprobante}` : 'Remito sin número'} del ${fechaLarga(r.fecha)}: ${plata(r.pendiente)}`);
      }
    }
  } else if (n(saldo) < 0) {
    lineas.push(`Tenemos un saldo a favor de ${plata(saldo)}.`);
  } else {
    lineas.push('Estamos al día: no les debemos nada.');
  }
  lineas.push('', 'Cualquier diferencia avisame. Gracias.');
  return lineas.join('\n');
}

/* ── Comparación con el resumen que publica el proveedor (docs/gestion-v19.sql: resumenes_proveedor) ── */
// Números de un comprobante para compararlo: todas las cifras juntas y el último grupo, sin ceros adelante
// ("FC A 0001-00000106" → "100000106" y "106"). Menos de 3 cifras no alcanza para decir que es el mismo.
function numerosDe(txt) {
  const grupos = String(txt ?? '').match(/\d+/g) ?? [];
  const sinCeros = s => s.replace(/^0+/, '');
  return [sinCeros(grupos.join('')), sinCeros(grupos.at(-1) ?? '')].filter(s => s.length >= 3);
}

/** ¿Es el mismo comprobante? ("FC A 0001-00000106" del proveedor = "106" o "0001-00000106" cargado en Recepción) */
export function mismoComprobante(a, b) {
  const nb = numerosDe(b);
  return numerosDe(a).some(x => nb.includes(x));
}

/**
 * Compara lo que dice el proveedor con la cuenta del sistema.
 * @param {{saldoProveedor: number, saldoSistema: number,
 *          docsProveedor: {comprobante: string, fecha?: string, saldo: number}[],
 *          remitosSistema: {id: number, nro_comprobante: string|null, fecha: string, pendiente: number}[]}} datos
 * @returns {{ diferencia: number, coinciden: boolean,
 *             docs: object[],            impagos según el proveedor (más viejo primero), con enSistema = está impago en el sistema
 *             soloProveedor: object[],   impagos según el proveedor que en el sistema no figuran impagos
 *             soloSistema: object[] }}   remitos impagos en el sistema que el proveedor no tiene pendientes
 */
export function compararResumen({ saldoProveedor, saldoSistema, docsProveedor, remitosSistema }) {
  const diferencia = pesos(centavos(saldoProveedor) - centavos(saldoSistema));
  const remitos = (remitosSistema ?? []).filter(r => centavos(r.pendiente) > 0)
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || a.id - b.id);
  const docs = (Array.isArray(docsProveedor) ? docsProveedor : []).filter(d => centavos(d.saldo) !== 0)
    .map(d => ({ ...d, enSistema: remitos.some(r => mismoComprobante(d.comprobante, r.nro_comprobante)) }))
    .sort((a, b) => String(a.fecha ?? '').localeCompare(String(b.fecha ?? '')) || String(a.comprobante).localeCompare(String(b.comprobante)));
  return {
    diferencia,
    coinciden: Math.abs(diferencia) < 1,
    docs,
    soloProveedor: docs.filter(d => !d.enSistema),
    soloSistema: remitos.filter(r => !docs.some(d => mismoComprobante(d.comprobante, r.nro_comprobante))),
  };
}

const TITULOS = { compra: 'Compra', pago: 'Pago', nota_credito: 'Nota de crédito', nota_debito: 'Nota de débito' };
/**
 * Título y detalle de un movimiento de cc_movimientos. Las compras y pagos importados de la planilla de Daniel son notas
 * con detalle "Planilla · Compra · RTO 123" (dev/importar-planilla-proveedores.mjs): se muestran como "Compra (planilla)".
 */
export function tituloMovimiento(m) {
  const detalle = m.detalle ?? '';
  const partes = detalle.split(' · ');
  if (String(m.tipo).startsWith('nota_') && partes[0] === 'Planilla' && partes.length >= 2) {
    return { titulo: `${partes[1]} (planilla)`, detalle: partes.slice(2).join(' · ') };
  }
  return { titulo: TITULOS[m.tipo] || m.tipo, detalle };
}

/* ── Facturas del resumen que no están cargadas, factura por total y plazo sugerido ── */
// Grupos de cifras sin ceros adelante: "FC A 0001-00000106" → ['1', '106']
const gruposDe = txt => (String(txt ?? '').match(/\d+/g) ?? []).map(g => g.replace(/^0+/, '') || '0');

/**
 * ¿Es el mismo número de comprobante? Si los dos traen punto de venta se compara todo ("0001-00000106" ≠ "0002-00000106":
 * las empresas de Cromosol repiten números); si uno trae solo el número ("106"), se compara con el último grupo.
 */
export function mismoNumero(a, b) {
  const ga = gruposDe(a), gb = gruposDe(b);
  if (!ga.length || !gb.length) return false;
  if (ga.length > 1 && gb.length > 1) return ga.join('-') === gb.join('-');
  return ga.at(-1) === gb.at(-1);
}

/** Lo que se carga de un comprobante del resumen: su total (ya trae IVA); si no lo trae, lo que dice el saldo. */
export const importeDoc = d => pesos(Math.abs(centavos(d?.total)) || Math.abs(centavos(d?.saldo)));

const numeroDoc = d => d?.comprobante || d?.numero || '';
const diasEntre = (a, b) => Math.abs(Math.round((aDia(a) - aDia(b)) / 864e5));

/**
 * Empareja comprobantes del resumen con lo cargado en el sistema; devuelve los que no tienen pareja.
 * Primero por número (completo y después solo el último grupo); los que no tienen número (de un lado o del otro),
 * por importe (±$1) y fecha (±3 días). Cada cosa del sistema tapa un solo comprobante.
 * motivoLibre (notas): del lado del sistema hay un texto escrito a mano ("devolución de 20 filtros"), no un número:
 * solo vale el número completo con punto de venta, y si no coincide se prueba siempre por importe y fecha.
 */
function sinPareja(docs, sistema, { motivoLibre = false } = {}) {
  const libres = [...sistema];
  const tomar = cumple => { const i = libres.findIndex(cumple); return i >= 0 && Boolean(libres.splice(i, 1)); };
  let quedan = docs.filter(d => !tomar(s => gruposDe(numeroDoc(d)).length > 1 && gruposDe(s.nro).length > 1 && mismoNumero(numeroDoc(d), s.nro)));
  if (!motivoLibre) quedan = quedan.filter(d => !tomar(s => mismoNumero(numeroDoc(d), s.nro)));
  return quedan.filter(d => !tomar(s => (motivoLibre || !gruposDe(numeroDoc(d)).length || !gruposDe(s.nro).length)
    && s.importe != null && Math.abs(centavos(importeDoc(d)) - centavos(s.importe)) <= 100
    && Boolean(d.fecha && s.fecha) && diasEntre(d.fecha, s.fecha) <= 3));
}

/**
 * Comprobantes impagos del último resumen del proveedor que no están cargados en el sistema.
 * @param {{docs: object[], compras: {id, nro_comprobante, fecha, total}[], notas: {id, motivo, fecha, monto}[]}} datos
 *        compras = todas las compras del proveedor; notas = sus notas de crédito no anuladas
 * @returns {{ facturas: object[], notas: object[], descartados: number }}  facturas (saldo a pagar) y notas de crédito
 *          (saldo a favor), más viejo primero; descartados = renglones del resumen sin un importe que se pueda leer
 */
export function sinCargar({ docs, compras, notas }) {
  const filas = (Array.isArray(docs) ? docs : []).filter(d => d && typeof d === 'object');
  const legible = d => d.saldo != null && d.saldo !== '' && Number.isFinite(Number(d.saldo));
  const lista = filas.filter(d => legible(d) && centavos(d.saldo) !== 0)
    .sort((a, b) => String(a.fecha ?? '').localeCompare(String(b.fecha ?? '')) || numeroDoc(a).localeCompare(numeroDoc(b)));
  const delSistema = (filas, nro, importe) => (Array.isArray(filas) ? filas : [])
    .map(x => ({ nro: x[nro], fecha: x.fecha, importe: x[importe] == null ? null : n(x[importe]) }));
  return {
    facturas: sinPareja(lista.filter(d => centavos(d.saldo) > 0), delSistema(compras, 'nro_comprobante', 'total')),
    notas: sinPareja(lista.filter(d => centavos(d.saldo) < 0), delSistema(notas, 'motivo', 'monto'), { motivoLibre: true }),
    descartados: filas.filter(d => !legible(d)).length,
  };
}

/** Plazo de pago según el resumen: los días entre fecha y vencimiento que más se repiten en las facturas (null si no hay). */
export function plazoSugerido(docs) {
  const veces = new Map();
  for (const d of Array.isArray(docs) ? docs : []) {
    if (!d?.fecha || !d?.vence || !(n(d.saldo) > 0)) continue;
    const dias = Math.round((aDia(d.vence) - aDia(d.fecha)) / 864e5);
    if (Number.isInteger(dias) && dias >= 1 && dias <= 365) veces.set(dias, (veces.get(dias) ?? 0) + 1);
  }
  let mejor = null;
  for (const [dias, k] of veces) if (!mejor || k > mejor.k || (k === mejor.k && dias < mejor.dias)) mejor = { dias, k };
  return mejor?.dias ?? null;
}

/**
 * Lo que se le pasa a confirmar_recepcion para cargar una factura solo por el total (sin artículos): un renglón
 * "Solo registrar" que no toca el stock ni los costos. El total ya trae IVA.
 */
export function compraPorTotal({ proveedor, nro, fecha, total, nota = null }) {
  const importe = pesos(centavos(total));
  return { proveedor, nro_comprobante: String(nro ?? '').trim() || null, fecha, total: importe, origen: 'manual', notas: nota,
    items: [{ descripcion: 'Factura cargada por el total (sin detalle de artículos)', cantidad: 1, costo_unit: importe, accion: 'solo' }] };
}

/** Factura del resumen → compra (número, fecha y total del comprobante; sin fecha, la de hoy). */
export const compraDesdeResumen = (d, proveedor, hoy) => compraPorTotal({ proveedor, nro: numeroDoc(d), fecha: d.fecha || hoy, total: importeDoc(d),
  nota: 'Cargada desde el resumen del proveedor' });

/** Nota de crédito del resumen → lo que se le pasa a registrar_nota_proveedor (el número queda en el motivo). */
export const notaDesdeResumen = (d, proveedor, hoy) => ({ proveedor, fecha: d.fecha || hoy, tipo: 'credito', monto: importeDoc(d),
  motivo: `${numeroDoc(d) || 'Nota de crédito'} · del resumen del proveedor`, recepcion_id: null });
