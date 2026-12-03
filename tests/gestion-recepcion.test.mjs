// tests/gestion-recepcion.test.mjs — Recepción: costo que se precarga y "Total de la factura" (gestion/recepcion-calc.js)
// Datos inventados (códigos y precios de prueba).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { precioDeFactura, totalFactura, estadoDelTotal, difiereDelLeido, leerPercepciones, pisaCosto, renglonIncompleto, leerDescuento, costoConDescuento, recalcularCosto } from '../gestion/recepcion-calc.js';

const ARTICULO = { precio_lista: 1000.5, precio_neto: 864.43 };

test('precioDeFactura: proveedor que factura a precio de lista (DM) → precio_lista', () => {
  assert.deepEqual(precioDeFactura(ARTICULO, 'lista'), { precio: 1000.5, sinLista: false });
});

test('precioDeFactura: neto (o sin la columna todavía) → precio_neto, como siempre', () => {
  assert.deepEqual(precioDeFactura(ARTICULO, 'neto'), { precio: 864.43, sinLista: false });
  assert.equal(precioDeFactura(ARTICULO, undefined).precio, 864.43);
  assert.equal(precioDeFactura(ARTICULO, null).precio, 864.43);
});

test('precioDeFactura: proveedor en lista y el artículo sin precio de lista → usa el neto y lo avisa', () => {
  assert.deepEqual(precioDeFactura({ precio_lista: null, precio_neto: 430 }, 'lista'), { precio: 430, sinLista: true });
  assert.deepEqual(precioDeFactura({ precio_lista: null, precio_neto: null }, 'lista'), { precio: null, sinLista: false });
});

test('precioDeFactura: en neto, si falta el neto usa el de lista (sin aviso)', () => {
  assert.deepEqual(precioDeFactura({ precio_lista: 500, precio_neto: null }, 'neto'), { precio: 500, sinLista: false });
});

test('totalFactura: IVA 21% sobre el subtotal, redondeado al centavo', () => {
  // 3 × 1000,50 + 2 × 333,33 = 3668,16 → IVA 770,3136 → 770,31 → total 4438,47
  const r = totalFactura({ subtotal: 3 * 1000.5 + 2 * 333.33, sumaIva: true, percepciones: null });
  assert.deepEqual(r, { subtotal: 3668.16, iva: 770.31, percepciones: 0, total: 4438.47 });
});

test('totalFactura: sin IVA el total es el subtotal (sin errores de coma: 3 × 1,10 = 3,30)', () => {
  assert.deepEqual(totalFactura({ subtotal: 3 * 1.1, sumaIva: false }), { subtotal: 3.3, iva: 0, percepciones: 0, total: 3.3 });
});

test('totalFactura: percepciones negativas no se suman', () => {
  assert.equal(totalFactura({ subtotal: 1000, sumaIva: false, percepciones: -50 }).total, 1000);
});

test('totalFactura: las percepciones / otros impuestos se suman al total', () => {
  const r = totalFactura({ subtotal: 10000, sumaIva: true, percepciones: 250.75 });
  assert.equal(r.iva, 2100);
  assert.equal(r.total, 12350.75);
  assert.equal(totalFactura({ subtotal: 10000, sumaIva: false, percepciones: 300 }).total, 10300);
});

test('estadoDelTotal: total = suma de renglones → sin IVA (cargas a mano de antes)', () => {
  assert.deepEqual(estadoDelTotal(2000, 2000), { sumaIva: false, percepciones: null });
  assert.deepEqual(estadoDelTotal(3.3, 3 * 1.1), { sumaIva: false, percepciones: null });   // 3,3000000000000003
  assert.deepEqual(estadoDelTotal(2000.01, 2000), { sumaIva: false, percepciones: null });  // 1 centavo de tolerancia
});

test('estadoDelTotal: con más de 1 centavo de diferencia ya no se toma como la suma (se respeta el total)', () => {
  assert.deepEqual(estadoDelTotal(2000.4, 2000), { totalFijo: 2000.4 });
  assert.deepEqual(estadoDelTotal(2420.5, 2000), { sumaIva: true, percepciones: 0.5 });
});

test('estadoDelTotal: total = suma × 1,21 → con IVA', () => {
  assert.deepEqual(estadoDelTotal(4438.47, 3668.16), { sumaIva: true, percepciones: null });
});

test('estadoDelTotal: total = suma × 1,21 + percepciones → con IVA y percepciones', () => {
  assert.deepEqual(estadoDelTotal(12350.75, 10000), { sumaIva: true, percepciones: 250.75 });
});

test('estadoDelTotal: un total que no encaja (leído por IA) se respeta tal cual', () => {
  assert.deepEqual(estadoDelTotal(11000, 10000), { totalFijo: 11000 });
  assert.deepEqual(estadoDelTotal(9000, 10000), { totalFijo: 9000 });
  assert.deepEqual(estadoDelTotal(20000, 10000), { totalFijo: 20000 });   // demasiado para ser percepciones
});

test('estadoDelTotal: sin total guardado → se calcula como carga a mano', () => {
  assert.deepEqual(estadoDelTotal(null, 500), { sumaIva: false, percepciones: null });
});

test('leerPercepciones: vacío = nada; número argentino válido; negativo o texto = error y no se suma', () => {
  assert.deepEqual(leerPercepciones(''), { valor: null, error: false });
  assert.deepEqual(leerPercepciones('  '), { valor: null, error: false });
  assert.deepEqual(leerPercepciones('1.250,50'), { valor: 1250.5, error: false });
  assert.deepEqual(leerPercepciones('500'), { valor: 500, error: false });
  assert.deepEqual(leerPercepciones('-50'), { valor: null, error: true });
  assert.deepEqual(leerPercepciones('abc'), { valor: null, error: true });
});

test('pisaCosto: el costo de la lista se puede reemplazar; uno tipeado a mano no', () => {
  assert.equal(pisaCosto({ costo: null }), true);
  assert.equal(pisaCosto({ costo: 100, costoAuto: true }), true);
  assert.equal(pisaCosto({ costo: 100, costoAuto: false }), false);   // Daniel lo cambió a mano
  assert.equal(pisaCosto({ costo: 100 }), false);                     // leído de la factura
});

test('difiereDelLeido: avisa si el total leído y el calculado difieren en más de $1', () => {
  assert.equal(difiereDelLeido(12100, 12100.8), false);
  assert.equal(difiereDelLeido(12100, 12102), true);
  assert.equal(difiereDelLeido(null, 12100), false);
  assert.equal(difiereDelLeido(undefined, 12100), false);
});

test('renglonIncompleto: costo vacío o $0 queda para revisar (no se confirma ni se crea un producto a $0)', () => {
  const bien = { legible: true, costo: 1500, cantidad: 2, descripcion: 'Óptica', accion: 'crear' };
  assert.equal(renglonIncompleto(bien), false);
  assert.equal(renglonIncompleto({ ...bien, costo: 0 }), true);
  assert.equal(renglonIncompleto({ ...bien, costo: null }), true);
  assert.equal(renglonIncompleto({ ...bien, cantidad: null }), true);
  assert.equal(renglonIncompleto({ ...bien, descripcion: '  ' }), true);
  assert.equal(renglonIncompleto({ ...bien, legible: false }), true);
  assert.equal(renglonIncompleto({ ...bien, accion: 'stock', producto_id: null }), true);
  assert.equal(renglonIncompleto({ ...bien, accion: 'stock', producto_id: 'p1' }), false);
});

test('leerDescuento: vacío = sin descuento; 0 a 100 vale (coma o punto); fuera de rango o texto = error', () => {
  assert.deepEqual(leerDescuento(''), { valor: null, error: false });
  assert.deepEqual(leerDescuento('20'), { valor: 20, error: false });
  assert.deepEqual(leerDescuento('12,5'), { valor: 12.5, error: false });
  assert.deepEqual(leerDescuento('0'), { valor: null, error: false });
  for (const mal of ['-5', '101', 'abc']) assert.deepEqual(leerDescuento(mal), { valor: null, error: true });
});

test('costoConDescuento: lista 78.400 con 20% → 62.720; redondea al centavo', () => {
  assert.equal(costoConDescuento(78400, 20), 62720);
  assert.equal(costoConDescuento(100.05, 33), 67.03);   // 67,0335
  assert.equal(costoConDescuento(500, null), 500);
  assert.equal(costoConDescuento(null, 20), null);
});

test('recalcularCosto: cambiar el % parte siempre de la base (no acumula) y un % inválido no se aplica', () => {
  const f = { costoBase: 78400, costo: 78400, descTxt: '20' };
  assert.equal(recalcularCosto(f).costo, 62720);
  f.descTxt = '10'; assert.equal(recalcularCosto(f).costo, 70560);   // no 56.448
  f.descTxt = '150'; recalcularCosto(f); assert.equal(f.costo, 78400); assert.equal(f.descError, true);
  f.descTxt = ''; assert.equal(recalcularCosto(f).costo, 78400); assert.equal(f.descError, false);
});

test('recalcularCosto: el costo tipeado a mano pasa a ser la nueva base', () => {
  const f = { costoBase: 78400, costo: 62720, descTxt: '20' };
  f.costoBase = 50000;   // Daniel tipea 50.000
  assert.equal(recalcularCosto(f).costo, 40000);
  f.descTxt = '10'; assert.equal(recalcularCosto(f).costo, 45000);
});

test('Desc. % acepta descuentos sucesivos en el renglón: 20+5 sobre 78.400 = 59.584', async () => {
  const { leerDescuento, costoConDescuento } = await import('../gestion/recepcion-calc.js');
  const { valor, error } = leerDescuento('20+5');
  assert.equal(error, false);
  assert.equal(costoConDescuento(78400, valor), 59584);
  assert.equal(leerDescuento('20+150').error, true);
  assert.equal(costoConDescuento(78400, leerDescuento('20').valor), 62720);
});
