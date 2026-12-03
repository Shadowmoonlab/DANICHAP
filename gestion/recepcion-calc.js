// gestion/recepcion-calc.js — Recepción (puro y testeable): qué costo se precarga desde la lista del proveedor y
// el "Total de la factura" (subtotal sin IVA + IVA 21% + percepciones). Los costos de los renglones van SIN IVA
// (son el costo del stock); el total con IVA es lo que se guarda en la compra (cuenta corriente y Libro diario).

import { numeroAR } from './texto.js?v=61';

const IVA = 21;                 // %
const MAX_PERCEPCIONES = 0.1;   // al reabrir una carga: más del 10% del subtotal ya no se toma como percepciones
const n = v => Number(v) || 0;
// "toFixed" antes de redondear: 1,005 × 100 da 100,4999… en JavaScript y el centavo se perdía
const centavos = v => Math.round(Number((n(v) * 100).toFixed(6)));
const pesos = c => c / 100;

/**
 * Costo unitario que figura en la factura del proveedor, según su configuración (proveedores.factura_precio,
 * docs/gestion-v20.sql): 'lista' → precio de lista (DM); cualquier otra cosa (o la columna sin crear) → neto.
 * Si falta ese precio, usa el otro. Devuelve { precio (en la moneda de la lista: pasarlo por aPesos),
 * sinLista: true si el proveedor factura a lista pero el artículo no tiene precio de lista y se usó el neto }.
 */
export function precioDeFactura(articulo, facturaPrecio) {
  const { precio_lista: lista, precio_neto: neto } = articulo || {};
  if (facturaPrecio !== 'lista') return { precio: neto ?? lista ?? null, sinLista: false };
  return { precio: lista ?? neto ?? null, sinLista: lista == null && neto != null };
}

/** Renglón que no se puede confirmar todavía: ilegible, sin cantidad o descripción, sin producto elegido, o con costo vacío o $0
 *  (a $0 nacería un producto gratis en la web o el costo propio quedaría en 0). */
export const renglonIncompleto = f => !f.legible || !(f.costo > 0) || !f.cantidad || !f.descripcion.trim() || (f.accion === 'stock' && !f.producto_id);

/** Si al completar por código se puede poner el costo de la lista: vacío o puesto por la lista (no tipeado a mano). */
export const pisaCosto = f => f.costo == null || f.costoAuto === true;

/**
 * Lo escrito en "Percepciones / otros impuestos": vacío = nada; un número argentino ("1.250,50") = ese valor;
 * negativo o algo que no es un número = error (no se suma y el campo se marca en rojo).
 */
export function leerPercepciones(texto) {
  if (!String(texto ?? '').trim()) return { valor: null, error: false };
  const n = numeroAR(texto);
  return n == null || n < 0 ? { valor: null, error: true } : { valor: n || null, error: false };
}

/**
 * Lo escrito en "Desc. %" de un renglón: vacío o 0 = sin descuento; un número de 0 a 100 = ese %;
 * negativo, mayor a 100 o algo que no es un número = error (no se aplica y el campo se marca en rojo).
 */
export function leerDescuento(texto) {
  if (!String(texto ?? '').trim()) return { valor: null, error: false };
  // Descuentos sucesivos en el mismo renglón (uno excepcional sobre otro): "20+5" → 24 (100 → 80 → 76)
  if (String(texto).includes('+')) {
    const ps = String(texto).split('+').map(t => numeroAR(t));
    if (ps.some(p => p == null || p < 0 || p > 100)) return { valor: null, error: true };
    const resto = ps.reduce((r, p) => r * (100 - p) / 100, 100);
    return { valor: 100 - resto || null, error: false };
  }
  const d = numeroAR(texto);
  return d == null || d < 0 || d > 100 ? { valor: null, error: true } : { valor: d || null, error: false };
}

/** Costo con el descuento aplicado, redondeado al centavo. */
export const costoConDescuento = (base, pct) => base == null ? null : pct ? pesos(centavos(n(base) * (1 - pct / 100))) : base;

/** Deja f.costo (lo que se guarda y se suma) = costoBase menos el "Desc. %" (f.descTxt). Siempre parte de la base: no acumula. */
export function recalcularCosto(f) {
  const { valor, error } = leerDescuento(f.descTxt);
  f.descError = error;
  f.costo = costoConDescuento(f.costoBase, valor);
  return f;
}

/**
 * Total de la factura: subtotal (suma de renglones, sin IVA) + IVA 21% (si se marca) + percepciones / otros impuestos.
 * Todo redondeado al centavo, como en la factura.
 */
export function totalFactura({ subtotal, sumaIva, percepciones }) {
  const sub = centavos(subtotal);
  const iva = sumaIva ? Math.round(Number((sub * IVA / 100).toFixed(6))) : 0;
  const perc = Math.max(0, centavos(percepciones));   // negativas no restan
  return { subtotal: pesos(sub), iva: pesos(iva), percepciones: pesos(perc), total: pesos(sub + iva + perc) };
}

/**
 * Al corregir una carga: con qué estado se reabre el bloque del total, a partir del total guardado y la suma de
 * sus renglones (con 1 centavo de tolerancia). Igual a la suma → sin IVA; igual a suma + IVA (+ percepciones
 * razonables) → con IVA. Si no encaja (por ej. un total leído de la factura con la IA), se respeta: { totalFijo }.
 */
export function estadoDelTotal(total, suma) {
  if (total == null) return { sumaIva: false, percepciones: null };
  const t = centavos(total);
  const conIva = totalFactura({ subtotal: suma, sumaIva: true });
  const sub = centavos(conIva.subtotal);
  if (Math.abs(t - sub) <= 1) return { sumaIva: false, percepciones: null };
  const resto = t - centavos(conIva.total);
  if (Math.abs(resto) <= 1) return { sumaIva: true, percepciones: null };
  if (resto > 0 && resto <= sub * MAX_PERCEPCIONES) return { sumaIva: true, percepciones: pesos(resto) };
  return { totalFijo: pesos(t) };
}

/** Carga por foto: ¿el total que leyó la IA difiere del calculado en más de $1? */
export function difiereDelLeido(leido, calculado) {
  if (leido == null || leido === '') return false;
  return Math.abs(centavos(leido) - centavos(calculado)) > 100;
}
