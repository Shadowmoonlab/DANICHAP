// tests/gestion-cuentas-v23.test.mjs — pedido de Daniel del 02/12 (gestion/cuentas-calc.js): Distrisuper con dos cuentas,
// descuento por pronto pago, resumen leído de un PDF, avisos de vencimiento y libro de cheques. Datos inventados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { porCuenta, descuentoPronto, resumenDesdeLectura, avisoVencimientos, ordenarCheques, sinCargar, importeDoc }
  from '../gestion/cuentas-calc.js';

const DOCS = [
  { comprobante: 'FA-000000102', condicion: 'DS', total: 1000.5, saldo: 750.5 },
  { comprobante: 'FA-000000101', condicion: 'PPAL', total: 1000, saldo: 1000 },
  { comprobante: 'FA-000000104', condicion: 'ppal', total: 200.1, saldo: 200.1 },
];

test('porCuenta: Distrisuper separa la cuenta principal y la DS, con subtotal de cada una', () => {
  const c = porCuenta(DOCS);
  assert.deepEqual(c.map(x => x.nombre), ['Cuenta principal', 'Cuenta DS']);
  assert.deepEqual(c.map(x => x.docs.length), [2, 1]);
  assert.deepEqual(c.map(x => x.subtotal), [1200.1, 750.5]);   // en centavos: sin 1200.1000000000001
  assert.equal(c.reduce((s, x) => s + x.subtotal, 0), 1950.6);
});

test('porCuenta: con una sola cuenta (u otro proveedor sin cuentas) no separa', () => {
  assert.equal(porCuenta([{ condicion: 'PPAL', saldo: 1 }, { condicion: 'PPAL', saldo: 2 }]), null);
  assert.equal(porCuenta([{ saldo: 1 }, { saldo: 2 }]), null);
  assert.equal(porCuenta(null), null);
});

test('porCuenta: lo que no trae cuenta va al final y el subtotal puede ser otro importe', () => {
  const c = porCuenta([{ condicion: 'DS', saldo: 10, total: 50 }, { saldo: 5, total: 7 }], importeDoc);
  assert.deepEqual(c.map(x => [x.nombre, x.subtotal]), [['Cuenta DS', 50], ['Sin cuenta', 7]]);
});

test('porCuenta + sinCargar: las facturas sin cargar conservan la cuenta para separarlas', () => {
  const { facturas } = sinCargar({ docs: DOCS, compras: [{ id: 1, nro_comprobante: '101', fecha: null, total: 1000 }], notas: [] });
  const c = porCuenta(facturas, importeDoc);
  assert.deepEqual(c.map(x => [x.nombre, x.docs.map(d => d.comprobante)]), [['Cuenta principal', ['FA-000000104']], ['Cuenta DS', ['FA-000000102']]]);
});

test('descuentoPronto: 5% sobre lo que se cancela, redondeado a centavos; sin % válido no hay descuento', () => {
  assert.equal(descuentoPronto(100000, 5), 5000);
  assert.equal(descuentoPronto(333.33, 3), 10);
  assert.equal(descuentoPronto(1000, 0), 0);
  assert.equal(descuentoPronto(1000, null), 0);
  assert.equal(descuentoPronto(1000, 100), 0);
  assert.equal(descuentoPronto(0, 5), 0);
});

test('resumenDesdeLectura: arma la fila de resumenes_proveedor como los robots', () => {
  const r = resumenDesdeLectura({ saldo: 1500.004, fecha: '2026-11-30', advertencias: ['revisar'], comprobantes: [
    { comprobante: 'FC A 0001-00000101', fecha: '2026-11-01', vence: '2026-12-01', total: 2000, saldo: 2000, condicion: 'PPAL' },
    { comprobante: 'NC A 0001-00000005', fecha: '2026-11-10', vence: null, total: -500, saldo: -500, condicion: null },
    { comprobante: 'cero', saldo: 0 }, { comprobante: 'raro', saldo: 'x' }] }, 'dm');
  assert.equal(r.proveedor, 'dm');
  assert.equal(r.saldo_segun_proveedor, 1500);
  assert.deepEqual(r.detalle.map(d => [d.comprobante, d.total, d.saldo, d.condicion]),
    [['FC A 0001-00000101', 2000, 2000, 'PPAL'], ['NC A 0001-00000005', 500, -500, null]]);
  assert.deepEqual(r.datos, { origen: 'pdf', fecha_resumen: '2026-11-30', advertencias: ['revisar'] });
  // Lo guardado funciona con "facturas sin cargar" igual que lo de un robot
  const { facturas, notas } = sinCargar({ docs: r.detalle, compras: [], notas: [] });
  assert.equal(facturas.length, 1); assert.equal(notas.length, 1);
});

test('resumenDesdeLectura: sin saldo legible no se guarda nada', () => {
  assert.equal(resumenDesdeLectura({ saldo: null, comprobantes: [] }, 'dm'), null);
  assert.equal(resumenDesdeLectura(null, 'dm'), null);
});

test('avisoVencimientos: separa vencidas de las que vencen en los próximos días y suma cada grupo', () => {
  const a = avisoVencimientos([
    { proveedor: 'dm', vence: '2026-11-20', queda: 100.1 },
    { proveedor: 'dm', vence: '2026-12-02', queda: 50 },
    { proveedor: 'cromosol', vence: '2026-12-09', queda: 0.2 },
  ], '2026-12-02');
  assert.deepEqual(a.vencidas.map(f => f.dias), [-12]);
  assert.deepEqual(a.porVencer.map(f => f.dias), [0, 7]);   // vence hoy = todavía no vencida
  assert.equal(a.totalVencido, 100.1);
  assert.equal(a.totalPorVencer, 50.2);
  assert.deepEqual(avisoVencimientos(null, '2026-12-02'), { vencidas: [], porVencer: [], totalVencido: 0, totalPorVencer: 0 });
});

test('ordenarCheques: a cobrar por fecha (sin fecha al final); cobrados y rechazados aparte; anulados afuera', () => {
  const o = ordenarCheques([
    { id: 1, cheque_estado: 'pendiente', cheque_fecha_cobro: '2026-12-20' },
    { id: 2, cheque_estado: 'pendiente', cheque_fecha_cobro: null },
    { id: 3, cheque_estado: 'pendiente', cheque_fecha_cobro: '2026-12-05' },
    { id: 4, cheque_estado: 'cobrado', cheque_estado_fecha: '2026-11-01' },
    { id: 5, cheque_estado: 'rechazado', cheque_estado_fecha: '2026-11-15', anulado: true },
    { id: 6, cheque_estado: 'pendiente', cheque_fecha_cobro: '2026-12-01', anulado: true },
    { id: 7, cheque_estado: 'cobrado', cheque_estado_fecha: '2026-11-20' },
    { id: 8, cheque_estado: 'cobrado', cheque_estado_fecha: '2026-11-21', anulado: true },   // pago anulado después
  ]);
  assert.deepEqual(o.pendientes.map(c => c.id), [3, 1, 2]);
  assert.deepEqual(o.cobrados.map(c => c.id), [7, 4]);
  assert.deepEqual(o.rechazados.map(c => c.id), [5]);
});

/* ── Precisiones de Daniel: varios descuentos por proveedor, buscador de proveedores ── */
import { descuentosDe, leerDescuentos, coincideProveedor, visibleCuenta } from '../gestion/cuentas-calc.js';

test('descuentosDe: la lista guardada en el proveedor, sin los renglones inválidos', () => {
  assert.deepEqual(descuentosDe({ descuentos: [{ nombre: 'Pagando a 7 días', pct: 5 }, { nombre: 'x', pct: 0 }, null, { pct: '3' }] }),
    [{ nombre: 'Pagando a 7 días', pct: 5 }, { nombre: '', pct: 3 }]);
  assert.deepEqual(descuentosDe({}), []);
  assert.deepEqual(descuentosDe(null), []);
  assert.deepEqual(descuentosDe({ descuentos: 'roto' }), []);
});

test('leerDescuentos: lo que escribe Daniel (con coma decimal); renglones vacíos se ignoran; % fuera de rango es error', () => {
  assert.deepEqual(leerDescuentos([{ nombre: ' Contado ', pct: '2,5' }, { nombre: '', pct: '' }, { nombre: 'A 7 días', pct: '5' }]),
    { lista: [{ nombre: 'Contado', pct: 2.5 }, { nombre: 'A 7 días', pct: 5 }], error: null });
  assert.match(leerDescuentos([{ nombre: 'Mal', pct: '150' }]).error, /mayor a 0 y menor a 100/);
  assert.deepEqual(leerDescuentos([{ nombre: 'Punto', pct: '5.5' }]).lista, [{ nombre: 'Punto', pct: 5.5 }]);
  assert.match(leerDescuentos([{ nombre: 'Sin %', pct: '' }]).error, /Sin %/);
  assert.deepEqual(leerDescuentos([]), { lista: [], error: null });
});

test('coincideProveedor: busca sin importar mayúsculas ni acentos; vacío muestra todos', () => {
  assert.equal(coincideProveedor({ nombre: 'Bosch Repuestos', proveedor: 'bosch' }, 'bo'), true);
  assert.equal(coincideProveedor({ nombre: 'Casa Peña', proveedor: 'pena' }, 'PENA'), true);
  assert.equal(coincideProveedor({ nombre: 'Almas', proveedor: 'almas' }, 'bo'), false);
  assert.equal(coincideProveedor({ nombre: 'Almas', proveedor: 'almas' }, '  '), true);
});

test('visibleCuenta: chips elegidos (con o sin deuda) y búsqueda se combinan', () => {
  const a = { nombre: 'Almas', proveedor: 'almas', saldo: 0 }, b = { nombre: 'Bosch', proveedor: 'bosch', saldo: 500 };
  assert.equal(visibleCuenta(a, '', new Set()), true);                      // sin chips: todos
  assert.equal(visibleCuenta(a, '', new Set(['almas'])), true);             // elegido sin deuda: aparece
  assert.equal(visibleCuenta(b, '', new Set(['almas'])), false);
  assert.equal(visibleCuenta(b, '', new Set(['almas', 'bosch'])), true);    // varios a la vez
  assert.equal(visibleCuenta(a, 'bo', new Set(['almas'])), false);          // además tiene que coincidir con la búsqueda
  assert.equal(visibleCuenta(b, 'bo', undefined), true);
});

/* ── Revisión: el descuento va sobre lo que el pago cancela; resumen con saldo y sin comprobantes avisa ── */
import { baseDescuento } from '../gestion/cuentas-calc.js';

test('baseDescuento: pagar $95.000 con 5% cancela $100.000; nunca más que lo que se debe de lo tildado', () => {
  assert.equal(baseDescuento(95000, 5, 100000), 100000);
  assert.equal(baseDescuento(100, 5, 300), 105.26);   // pago parcial: no se descuenta sobre toda la deuda
  assert.equal(baseDescuento(200000, 5, 100000), 100000);
  assert.equal(baseDescuento(95000, 5, null), 100000); // pago a cuenta: sobre lo pagado
  assert.equal(baseDescuento(0, 5, 1000), 0);
  assert.equal(baseDescuento(1000, 0, 1000), 0);
});

test('resumenDesdeLectura: saldo distinto de cero sin comprobantes legibles queda como advertencia', () => {
  assert.match(resumenDesdeLectura({ saldo: 5000, comprobantes: [] }, 'x').datos.advertencias.join(' '), /no se leyó ningún comprobante/);
  assert.deepEqual(resumenDesdeLectura({ saldo: 0, comprobantes: [] }, 'x').datos.advertencias, []);
});
