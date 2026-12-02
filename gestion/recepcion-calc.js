// gestion/recepcion-calc.js — Recepción (puro y testeable): qué costo se precarga desde la lista del proveedor y
// el "Total de la factura" (subtotal sin IVA + IVA 21% + percepciones). Los costos de los renglones van SIN IVA
// (son el costo del stock); el total con IVA es lo que se guarda en la compra (cuenta corriente y Libro diario).

const IVA = 21;                 // %
const MAX_PERCEPCIONES = 0.1;   // al reabrir una carga: más del 10% del subtotal ya no se toma como percepciones
const n = v => Number(v) || 0;
// "toFixed" antes de redondear: 1,005 × 100 da 100,4999… en JavaScript y el centavo se perdía
const centavos = v => Math.round(Number((n(v) * 100).toFixed(6)));
const pesos = c => c / 100;

/**
 * Costo unitario que figura en la factura del proveedor, según su configuración (proveedores.factura_precio,
 * docs/gestion-v20.sql): 'lista' → precio de lista (DM); cualquier otra cosa (o la columna sin crear) → neto.
 * Si falta ese precio, usa el otro. Devuelve el precio en la moneda de la lista (pasarlo por aPesos).
 */
export function precioDeFactura(articulo, facturaPrecio) {
  const { precio_lista: lista, precio_neto: neto } = articulo || {};
  return facturaPrecio === 'lista' ? (lista ?? neto ?? null) : (neto ?? lista ?? null);
}

/**
 * Total de la factura: subtotal (suma de renglones, sin IVA) + IVA 21% (si se marca) + percepciones / otros impuestos.
 * Todo redondeado al centavo, como en la factura.
 */
export function totalFactura({ subtotal, sumaIva, percepciones }) {
  const sub = centavos(subtotal);
  const iva = sumaIva ? Math.round(Number((sub * IVA / 100).toFixed(6))) : 0;
  const perc = centavos(percepciones);
  return { subtotal: pesos(sub), iva: pesos(iva), percepciones: pesos(perc), total: pesos(sub + iva + perc) };
}

/**
 * Al corregir una carga: con qué estado se reabre el bloque del total, a partir del total guardado y la suma de
 * sus renglones. Igual a la suma → sin IVA; igual a suma + IVA (+ percepciones razonables) → con IVA.
 * Si no encaja (por ej. un total leído de la factura con la IA), se respeta: { totalFijo }.
 */
export function estadoDelTotal(total, suma) {
  if (total == null) return { sumaIva: false, percepciones: null };
  const t = centavos(total);
  const conIva = totalFactura({ subtotal: suma, sumaIva: true });
  const sub = centavos(conIva.subtotal);
  if (Math.abs(t - sub) < 100) return { sumaIva: false, percepciones: null };
  const resto = t - centavos(conIva.total);
  if (Math.abs(resto) < 100) return { sumaIva: true, percepciones: null };
  if (resto > 0 && resto <= sub * MAX_PERCEPCIONES) return { sumaIva: true, percepciones: pesos(resto) };
  return { totalFijo: pesos(t) };
}

/** Carga por foto: ¿el total que leyó la IA difiere del calculado en más de $1? */
export function difiereDelLeido(leido, calculado) {
  if (leido == null || leido === '') return false;
  return Math.abs(centavos(leido) - centavos(calculado)) > 100;
}
