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
export function repartirPago(monto, remitos, ordenar = true) {   // ordenar=false: en el orden que vienen (el que tildó Daniel)
  let queda = Math.max(0, centavos(monto));
  const aplicaciones = [];
  const utiles = [...remitos].filter(r => centavos(r.pendiente) > 0);
  const ordenados = !ordenar ? utiles
    : utiles.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || a.id - b.id);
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

/* ── Pedido de Daniel del 02/12 (docs/gestion-v23.sql) ── */
const NOMBRES_CUENTA = { PPAL: 'Cuenta principal', DS: 'Cuenta DS' };

/**
 * Comprobantes separados por cuenta (Distrisuper tiene dos: condicion 'PPAL' y 'DS'). Si todos son de la misma cuenta
 * (o el proveedor no las separa) devuelve null y se muestra la lista de siempre.
 * @param {object[]} docs  comprobantes del resumen
 * @param {(d: object) => number} importe  qué se suma en el subtotal (por defecto el saldo)
 * @returns {null | {cuenta: string|null, nombre: string, docs: object[], subtotal: number}[]}  la principal primero
 */
export function porCuenta(docs, importe = d => n(d.saldo)) {
  const lista = Array.isArray(docs) ? docs : [];
  const clave = d => (d?.condicion ? String(d.condicion).trim().toUpperCase() : null);
  const cuentas = [...new Set(lista.map(clave))];
  if (cuentas.length < 2) return null;
  const orden = c => (c === 'PPAL' ? 0 : c == null ? 2 : 1);
  return cuentas.sort((a, b) => orden(a) - orden(b) || String(a).localeCompare(String(b))).map(c => {
    const suyos = lista.filter(d => clave(d) === c);
    return { cuenta: c, nombre: c == null ? 'Sin cuenta' : NOMBRES_CUENTA[c] || `Cuenta ${c}`, docs: suyos,
      subtotal: pesos(suyos.reduce((s, d) => s + centavos(importe(d)), 0)) };
  });
}

/**
 * Sobre cuánto va el descuento: lo que el pago cancela contando el descuento (pagar 95.000 con 5% cancela 100.000),
 * nunca más que lo pendiente de los remitos tildados (null: pago a cuenta, sin tope).
 */
export function baseDescuento(valor, pct, pendiente) {
  const p = n(pct);
  if (!(p > 0 && p < 100) || !(n(valor) > 0)) return 0;
  const cancela = Math.round(centavos(valor) * 100 / (100 - p));
  return pesos(pendiente == null ? cancela : Math.min(cancela, centavos(pendiente)));
}

/** Descuento por pronto pago: el % del proveedor sobre lo que se cancela, en centavos (0 si no hay % válido). */
export function descuentoPronto(base, pct) {
  const p = n(pct);
  if (!(p > 0 && p < 100) || !(n(base) > 0)) return 0;
  return pesos(Math.round(centavos(base) * p / 100));
}

/**
 * Pago de las facturas tildadas con el descuento del proveedor aplicado factura por factura:
 * lo que se paga + lo que se descuenta = lo que debe cada una, así quedan canceladas completas.
 * @returns {{ bruto: number, descuento: number, neto: number, filas: {recepcion_id: number, pago: number, descuento: number}[] }}
 */
export function planPago(remitos, pct) {
  const filas = remitos.filter(r => centavos(r.pendiente) > 0).map(r => {
    const debe = centavos(r.pendiente), d = centavos(descuentoPronto(pesos(debe), pct));
    return { recepcion_id: r.id, pago: pesos(debe - d), descuento: pesos(d), debe };
  });
  const suma = k => pesos(filas.reduce((s, f) => s + (k === 'debe' ? f.debe : centavos(f[k])), 0));
  return { bruto: suma('debe'), descuento: suma('descuento'), neto: suma('pago'), filas: filas.map(({ debe, ...f }) => f) };
}

/**
 * Resumen leído de un PDF (edge function leer-factura con tipo 'resumen') → fila de resumenes_proveedor, con la misma
 * forma que guardan los robots (detalle: [{ comprobante, fecha, vence, total, saldo, condicion }]). Sin saldo legible: null.
 */
export function resumenDesdeLectura(datos, proveedor) {
  const saldo = datos?.saldo;
  if (typeof saldo !== 'number' || !Number.isFinite(saldo)) return null;
  const detalle = (Array.isArray(datos.comprobantes) ? datos.comprobantes : [])
    .filter(c => c && Number.isFinite(Number(c.saldo)) && centavos(c.saldo) !== 0)
    .map(c => ({ comprobante: c.comprobante || null, fecha: c.fecha || null, vence: c.vence || null,
      total: c.total == null ? null : Math.abs(n(c.total)), saldo: pesos(centavos(c.saldo)), condicion: c.condicion || null }));
  const advertencias = Array.isArray(datos.advertencias) ? [...datos.advertencias] : [];
  // Sin detalle la comparación diría "no te falta cargar nada": que se note antes de guardar
  if (!detalle.length && centavos(saldo) !== 0) advertencias.push('Hay saldo pero no se leyó ningún comprobante pendiente');
  return { proveedor, saldo_segun_proveedor: pesos(centavos(saldo)), detalle,
    datos: { origen: 'pdf', fecha_resumen: datos.fecha || null, advertencias } };
}

/**
 * Vencimientos (cc_vencimientos de la base) separados en vencidas y las que vencen en los próximos días.
 * @returns {{ vencidas: object[], porVencer: object[], totalVencido: number, totalPorVencer: number }}  con dias = días al vencimiento (negativo: vencida)
 */
export function avisoVencimientos(filas, hoy) {
  const con = (Array.isArray(filas) ? filas : []).map(f => ({ ...f, dias: 0 - diasVencido(f.vence, hoy) || 0 }));
  const vencidas = con.filter(f => f.dias < 0), porVencer = con.filter(f => f.dias >= 0);
  const suma = l => pesos(l.reduce((s, f) => s + centavos(f.queda), 0));
  return { vencidas, porVencer, totalVencido: suma(vencidas), totalPorVencer: suma(porVencer) };
}

/** Cheques entregados: los pendientes por fecha de cobro (sin fecha, al final); después los cobrados y rechazados, más nuevos primero. */
export function ordenarCheques(cheques) {
  const lista = Array.isArray(cheques) ? cheques : [];
  const pend = lista.filter(c => (c.cheque_estado ?? 'pendiente') === 'pendiente' && !c.anulado)
    .sort((a, b) => (a.cheque_fecha_cobro ? 0 : 1) - (b.cheque_fecha_cobro ? 0 : 1)
      || String(a.cheque_fecha_cobro ?? '').localeCompare(String(b.cheque_fecha_cobro ?? '')) || a.id - b.id);
  // Un cobrado cuyo pago después se anuló ya no es un cheque entregado; el rechazado sí se ve (su pago se anula al rechazarlo)
  const cerrados = lista.filter(c => !pend.includes(c) && ((c.cheque_estado === 'cobrado' && !c.anulado) || c.cheque_estado === 'rechazado'))
    .sort((a, b) => String(b.cheque_estado_fecha ?? '').localeCompare(String(a.cheque_estado_fecha ?? '')) || b.id - a.id);
  return { pendientes: pend, cobrados: cerrados.filter(c => c.cheque_estado === 'cobrado'), rechazados: cerrados.filter(c => c.cheque_estado === 'rechazado') };
}

/* ── Precisiones de Daniel: varios descuentos por proveedor (proveedores.descuentos) y buscador ── */
const pctValido = p => Number.isFinite(p) && p > 0 && p < 100;

/** "10+4" (o "10 + 4", "2,5") → [10, 4]; null si algún % no sirve. */
export function leerPcts(txt) {
  const l = String(txt ?? '').split('+').map(t => Number(t.trim().replace(',', '.')));   // un % no tiene miles: "5.5" y "5,5" son cinco y medio
  return l.length && l.every(pctValido) ? l : null;
}

/** % equivalente de descuentos en cascada: 10+4 → 13,6 (100.000 → 90.000 → 86.400). */
export const pctEfectivo = pcts => Math.round((100 - pcts.reduce((resto, p) => resto * (100 - p) / 100, 100)) * 1e6) / 1e6;

/** Descuentos por pronto pago guardados en el proveedor: [{ nombre, pct, pcts? }] (pcts: la cascada "10+4"), sin los renglones inválidos. */
export function descuentosDe(p) {
  return (Array.isArray(p?.descuentos) ? p.descuentos : [])
    .filter(d => d && typeof d === 'object' && pctValido(Number(d.pct)))
    .map(d => ({ nombre: String(d.nombre ?? '').trim(), pct: Number(d.pct),
      ...(Array.isArray(d.pcts) && d.pcts.length > 1 && d.pcts.every(x => pctValido(Number(x))) ? { pcts: d.pcts.map(Number) } : {}) }));
}

/**
 * Renglones del editor de descuentos ({ nombre, pct } como texto) → lista para guardar, o el error a mostrar.
 * El % se escribe como en Argentina ("2,5"); un renglón sin nombre ni % se ignora.
 */
export function leerDescuentos(filas) {
  const lista = [];
  for (const f of Array.isArray(filas) ? filas : []) {
    const nombre = String(f?.nombre ?? '').trim().slice(0, 80);
    const txt = String(f?.pct ?? '').trim();
    if (!nombre && !txt) continue;
    const pcts = leerPcts(txt);
    if (!pcts) return { lista: [], error: `El descuento${nombre ? ` "${nombre}"` : ''} va en %: un número mayor a 0 y menor a 100 (o varios con +, como 10+4)` };
    lista.push(pcts.length > 1 ? { nombre, pct: pctEfectivo(pcts), pcts } : { nombre, pct: pcts[0] });
  }
  return { lista, error: null };
}

const sinAcentos = t => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
/** Buscador de Cuentas corrientes: el nombre (o el código) contiene lo escrito, sin mayúsculas ni acentos. */
export const coincideProveedor = (f, q) => !String(q ?? '').trim()
  || [f?.nombre, f?.proveedor].some(x => sinAcentos(x).includes(sinAcentos(String(q).trim())));

/** Cuentas corrientes: ¿se ve este proveedor? Tiene que estar entre los chips elegidos (ninguno elegido = todos) y coincidir con la búsqueda. */
export const visibleCuenta = (f, q, elegidos) => (!elegidos?.size || elegidos.has(f?.proveedor)) && coincideProveedor(f, q);

/* ── Tablero de proveedores (arriba de la lista de Cuentas corrientes) ───────────────────────────── */
const sumarDias = (hoy, k) => { const d = aDia(hoy); d.setDate(d.getDate() + k); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Total adeudado, lo vencido y los `limite` proveedores a los que más se les debe (cc_proveedores). */
export function tableroDeuda(filas, limite = 5) {
  const lista = Array.isArray(filas) ? filas : [];
  const vencidoDe = f => centavos(f.vencido_30) + centavos(f.vencido_60) + centavos(f.vencido_mas);
  return {
    total: totalAdeudado(lista),
    vencido: pesos(lista.reduce((s, f) => s + vencidoDe(f), 0)),
    top: lista.filter(f => centavos(f.saldo) > 0).sort((a, b) => n(b.saldo) - n(a.saldo)).slice(0, limite),
  };
}

/** Cheques entregados que se cobran en los próximos `dias` días (incluye los que ya se pueden cobrar): cantidad y total. */
export function chequesPorCobrar(cheques, hoy, dias = 7) {
  const tope = sumarDias(hoy, dias);
  const lista = (Array.isArray(cheques) ? cheques : []).filter(c => ['cheque', 'echeq'].includes(c.medio) && !c.anulado
    && (c.cheque_estado ?? 'pendiente') === 'pendiente' && c.cheque_fecha_cobro && String(c.cheque_fecha_cobro).slice(0, 10) <= tope);
  return { cantidad: lista.length, total: pesos(lista.reduce((s, c) => s + centavos(c.monto), 0)) };
}

/**
 * Lo que dicen los resúmenes de los proveedores contra lo que dice el sistema, solo de los que tienen resumen (el último de cada uno).
 * `diferencia` = suma de (proveedor - sistema): positivo = el proveedor dice que se le debe más.
 * @param {{proveedor: string, saldo: number}[]} filas  cc_proveedores
 * @param {{proveedor: string, fecha_lectura: string, saldo_segun_proveedor: number|null}[]} resumenes
 */
export function diferenciaResumenes(filas, resumenes) {
  const ultimo = new Map();
  for (const r of Array.isArray(resumenes) ? resumenes : []) {
    if (r.saldo_segun_proveedor == null) continue;
    const prev = ultimo.get(r.proveedor);
    if (!prev || String(r.fecha_lectura) > String(prev.fecha_lectura)) ultimo.set(r.proveedor, r);
  }
  let total = 0, conDiferencia = 0, conResumen = 0;
  for (const f of Array.isArray(filas) ? filas : []) {
    const r = ultimo.get(f.proveedor);
    if (!r) continue;
    const d = centavos(r.saldo_segun_proveedor) - centavos(f.saldo);
    conResumen++; total += d;
    if (Math.abs(d) >= 100) conDiferencia++;
  }
  return { diferencia: pesos(total), conResumen, conDiferencia };
}
