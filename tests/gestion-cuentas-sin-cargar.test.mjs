// tests/gestion-cuentas-sin-cargar.test.mjs — facturas del resumen del proveedor que no están cargadas, factura por total
// y plazo sugerido (gestion/cuentas-calc.js). Todos los datos son inventados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mismoNumero, sinCargar, plazoSugerido, compraPorTotal, compraDesdeResumen, notaDesdeResumen, importeDoc }
  from '../gestion/cuentas-calc.js';

test('mismoNumero: mismo comprobante escrito distinto', () => {
  assert.equal(mismoNumero('FC A 0001-00000106', '0001-00000106'), true);
  assert.equal(mismoNumero('FC A 0001-00000106', 'A 1-106'), true);
  assert.equal(mismoNumero('FC A 0001-00000106', '106'), true);       // Daniel escribió solo el número
  assert.equal(mismoNumero('FA-000000101', '101'), true);
  assert.equal(mismoNumero('FA-000000101', 'FA-000000101'), true);
});

test('mismoNumero: otro punto de venta u otro número no es el mismo', () => {
  assert.equal(mismoNumero('FC A 0001-00000106', '0002-00000106'), false);   // las empresas de Cromosol repiten números
  assert.equal(mismoNumero('FC A 0001-00000106', '107'), false);
  assert.equal(mismoNumero('FC A 0001-00000106', null), false);
  assert.equal(mismoNumero('', ''), false);
  assert.equal(mismoNumero('Factura', 'Factura'), false);   // sin cifras no hay número que comparar
});

const DOCS = [
  { comprobante: 'FC A 0001-00000106', tipo: 'FC A', numero: '0001-00000106', fecha: '2026-11-02', vence: '2026-12-02', total: 121000, saldo: 121000 },
  { comprobante: 'FC A 0001-00000107', tipo: 'FC A', numero: '0001-00000107', fecha: '2026-11-05', vence: '2026-12-05', total: 60500, saldo: 60500 },
  { comprobante: 'FC A 0002-00000106', tipo: 'FC A', numero: '0002-00000106', fecha: '2026-11-06', vence: '2026-12-06', total: 24200, saldo: 4200 },
  { comprobante: 'NC A 0001-00000019', tipo: 'NC A', numero: '0001-00000019', fecha: '2026-11-07', vence: '2026-11-07', total: 12100, saldo: -12100 },
  { comprobante: 'NC A 0001-00000020', tipo: 'NC A', numero: '0001-00000020', fecha: '2026-11-08', vence: null, total: -5000, saldo: -5000 },
  { comprobante: '', tipo: null, numero: null, fecha: '2026-11-10', vence: null, total: 9999.5, saldo: 9999.5 },
  { comprobante: '', tipo: null, numero: null, fecha: '2026-11-12', vence: null, total: 7000, saldo: 7000 },
  { comprobante: 'FC A 0001-00000108', fecha: '2026-11-13', total: 3000, saldo: 0 },   // pagada: no es impaga
];
const COMPRAS = [
  { id: 1, nro_comprobante: '106', fecha: '2026-11-02', total: 121000 },          // la 0001-106, escrita a mano
  { id: 2, nro_comprobante: null, fecha: '2026-11-12', total: 9999 },             // sin número: la del 10/11 por total y fecha
  { id: 3, nro_comprobante: 'R-555', fecha: '2026-11-13', total: 7000.8 },        // el comprobante sin número de $ 7.000 es este
];
const NOTAS = [{ id: 9, motivo: 'NC A 0001-00000019 · del resumen del proveedor', fecha: '2026-11-07', monto: 12100 }];

test('sinCargar: facturas impagas que no están en el sistema (por número; sin número, por total ±$1 y fecha ±3 días)', () => {
  const r = sinCargar({ docs: DOCS, compras: COMPRAS, notas: NOTAS });
  assert.deepEqual(r.facturas.map(d => d.comprobante || `sin número ${d.fecha}`),
    ['FC A 0001-00000107', 'FC A 0002-00000106']);
  assert.deepEqual(r.notas.map(d => d.comprobante), ['NC A 0001-00000020']);
});

test('sinCargar: una compra del sistema tapa un solo comprobante del resumen', () => {
  const docs = [{ comprobante: '', fecha: '2026-11-10', total: 5000, saldo: 5000 }, { comprobante: '', fecha: '2026-11-11', total: 5000, saldo: 5000 }];
  const r = sinCargar({ docs, compras: [{ id: 1, nro_comprobante: null, fecha: '2026-11-10', total: 5000 }], notas: [] });
  assert.equal(r.facturas.length, 1);
  assert.equal(r.facturas[0].fecha, '2026-11-11');
});

test('sinCargar: lo de más de 3 días o más de $1 de diferencia no se considera la misma compra', () => {
  const docs = [{ comprobante: '', fecha: '2026-11-10', total: 5000, saldo: 5000 }, { comprobante: '', fecha: '2026-11-20', total: 8000, saldo: 8000 }];
  const compras = [{ id: 1, nro_comprobante: null, fecha: '2026-11-14', total: 5000 }, { id: 2, nro_comprobante: null, fecha: '2026-11-20', total: 8001.5 }];
  assert.equal(sinCargar({ docs, compras, notas: [] }).facturas.length, 2);
});

test('sinCargar: sin resumen o con datos raros no falla', () => {
  assert.deepEqual(sinCargar({ docs: null, compras: null, notas: undefined }), { facturas: [], notas: [], descartados: 0 });
  assert.deepEqual(sinCargar({ docs: [null, { saldo: 'x' }], compras: [], notas: [] }), { facturas: [], notas: [], descartados: 1 });
});

test('importeDoc: el total del comprobante (ya trae IVA); sin total, lo que dice el saldo', () => {
  assert.equal(importeDoc({ total: 121000, saldo: 60000 }), 121000);
  assert.equal(importeDoc({ total: 0, saldo: 5000 }), 5000);
  assert.equal(importeDoc({ total: -5000, saldo: -5000 }), 5000);
  assert.equal(importeDoc({ total: '1000.506', saldo: 1 }), 1000.51);
});

test('plazoSugerido: los días entre la fecha y el vencimiento que más se repiten', () => {
  assert.equal(plazoSugerido(DOCS), 30);
  assert.equal(plazoSugerido([{ fecha: '2026-11-01', vence: '2026-11-16', saldo: 1 }, { fecha: '2026-11-02', vence: '2026-12-02', saldo: 1 },
    { fecha: '2026-11-03', vence: '2026-11-18', saldo: 1 }]), 15);
});

test('plazoSugerido: sin vencimientos (Distrisuper), vence el mismo día o fechas raras → sin sugerencia', () => {
  assert.equal(plazoSugerido([{ fecha: '2026-11-01', vence: null, saldo: 100 }]), null);
  assert.equal(plazoSugerido([{ fecha: '2026-11-01', vence: '2026-11-01', saldo: 100 }]), null);
  assert.equal(plazoSugerido([{ fecha: 'mal', vence: '2026-11-01', saldo: 100 }, { fecha: '2026-01-01', vence: '2027-06-01', saldo: 100 }]), null);
  assert.equal(plazoSugerido([{ fecha: '2026-11-01', vence: '2026-12-01', saldo: -100 }]), null);   // las notas de crédito no cuentan
  assert.equal(plazoSugerido(null), null);
});

test('compraPorTotal: una compra con un renglón que no toca el stock', () => {
  const p = compraPorTotal({ proveedor: 'prov-prueba', nro: '  0001-00000123 ', fecha: '2026-11-20', total: 1210.004 });
  assert.equal(p.proveedor, 'prov-prueba');
  assert.equal(p.nro_comprobante, '0001-00000123');
  assert.equal(p.fecha, '2026-11-20');
  assert.equal(p.total, 1210);
  assert.equal(p.origen, 'manual');
  assert.equal(p.items.length, 1);
  assert.deepEqual({ ...p.items[0], descripcion: undefined }, { descripcion: undefined, cantidad: 1, costo_unit: 1210, accion: 'solo' });
  assert.ok(p.items[0].descripcion.length > 0);
  assert.equal(compraPorTotal({ proveedor: 'x', nro: '   ', fecha: '2026-11-20', total: 5 }).nro_comprobante, null);
});

test('compraDesdeResumen / notaDesdeResumen: número, fecha y total del comprobante', () => {
  const c = compraDesdeResumen(DOCS[2], 'cromo-prueba', '2026-12-01');
  assert.equal(c.nro_comprobante, 'FC A 0002-00000106');
  assert.equal(c.fecha, '2026-11-06');
  assert.equal(c.total, 24200);
  assert.equal(c.items[0].accion, 'solo');
  assert.equal(compraDesdeResumen({ comprobante: '', numero: '', fecha: null, total: 50, saldo: 50 }, 'x', '2026-12-01').fecha, '2026-12-01');
  const n = notaDesdeResumen(DOCS[4], 'cromo-prueba', '2026-12-01');
  assert.deepEqual(n, { proveedor: 'cromo-prueba', fecha: '2026-11-08', tipo: 'credito', monto: 5000,
    motivo: 'NC A 0001-00000020 · del resumen del proveedor', recepcion_id: null });
});

test('sinCargar: notas de crédito cargadas a mano con un motivo libre (el motivo no es un número de comprobante)', () => {
  const docs = [
    { comprobante: 'NC A 0001-00000019', fecha: '2026-11-07', total: -12100, saldo: -12100 },
    { comprobante: 'NC A 0001-00000020', fecha: '2026-11-20', total: -3000, saldo: -3000 },
  ];
  const notas = [
    { id: 1, motivo: 'Devolución 3 filtros', fecha: '2026-11-08', monto: 12100 },   // la 19, cargada a mano: por importe y fecha
    { id: 2, motivo: 'devolución de 20 filtros', fecha: '2026-10-01', monto: 999 },  // el "20" del motivo no es la NC 20
  ];
  assert.deepEqual(sinCargar({ docs, compras: [], notas }).notas.map(d => d.comprobante), ['NC A 0001-00000020']);
});

test('sinCargar: los renglones del resumen que no se pueden leer se cuentan (no se esconden)', () => {
  const r = sinCargar({ docs: [{ comprobante: 'FC 1', saldo: '1.234,56' }, { comprobante: 'FC 2' }, { comprobante: 'FC 3', saldo: 0 }, null], compras: [], notas: [] });
  assert.equal(r.descartados, 2);   // sin importe o con un importe ilegible; el saldo 0 está pagado, no es un error
  assert.equal(sinCargar({ docs: [], compras: [], notas: [] }).descartados, 0);
});
