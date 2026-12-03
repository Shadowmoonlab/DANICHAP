// Tablero de proveedores de Cuentas corrientes: deuda, cheques por cobrar y diferencia contra los resúmenes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tableroDeuda, chequesPorCobrar, diferenciaResumenes } from '../gestion/cuentas-calc.js';

const filas = [
  { proveedor: 'a', nombre: 'A', saldo: 1000, vencido_30: 100, vencido_60: 50, vencido_mas: 0 },
  { proveedor: 'b', nombre: 'B', saldo: 5000, vencido_30: 0, vencido_60: 0, vencido_mas: 200 },
  { proveedor: 'c', nombre: 'C', saldo: -300, vencido_30: 0, vencido_60: 0, vencido_mas: 0 },
  { proveedor: 'd', nombre: 'D', saldo: 0, vencido_30: 0, vencido_60: 0, vencido_mas: 0 },
];

test('tableroDeuda: total (sin saldos a favor), vencido y top ordenado', () => {
  const t = tableroDeuda(filas);
  assert.equal(t.total, 6000);
  assert.equal(t.vencido, 350);
  assert.deepEqual(t.top.map(f => f.proveedor), ['b', 'a']);
});

test('tableroDeuda: top limitado y sin datos', () => {
  const muchas = Array.from({ length: 8 }, (_, i) => ({ proveedor: `p${i}`, saldo: i + 1 }));
  assert.deepEqual(tableroDeuda(muchas).top.map(f => f.proveedor), ['p7', 'p6', 'p5', 'p4', 'p3']);
  assert.deepEqual(tableroDeuda(null), { total: 0, vencido: 0, top: [] });
});

test('chequesPorCobrar: pendientes hasta 7 días (con los ya cobrables), sin anulados ni cobrados ni otros medios', () => {
  const c = (o) => ({ medio: 'cheque', cheque_estado: 'pendiente', anulado: false, monto: 100, cheque_fecha_cobro: '2026-12-05', ...o });
  const r = chequesPorCobrar([
    c({}), c({ medio: 'echeq', cheque_fecha_cobro: '2026-12-10', monto: 50.5 }), c({ cheque_fecha_cobro: '2026-11-30' }),
    c({ cheque_fecha_cobro: '2026-12-11' }), c({ anulado: true }), c({ cheque_estado: 'cobrado' }), c({ medio: 'efectivo' }), c({ cheque_fecha_cobro: null }),
  ], '2026-12-03');
  assert.deepEqual(r, { cantidad: 3, total: 250.5 });
  assert.deepEqual(chequesPorCobrar(undefined, '2026-12-03'), { cantidad: 0, total: 0 });
});

test('diferenciaResumenes: usa el último resumen de cada proveedor y solo cuenta los que tienen', () => {
  const res = [
    { proveedor: 'a', fecha_lectura: '2026-11-01', saldo_segun_proveedor: 0 },
    { proveedor: 'a', fecha_lectura: '2026-12-01', saldo_segun_proveedor: 1500 },
    { proveedor: 'b', fecha_lectura: '2026-12-01', saldo_segun_proveedor: 5000 },
    { proveedor: 'c', fecha_lectura: '2026-12-01', saldo_segun_proveedor: null },
  ];
  assert.deepEqual(diferenciaResumenes(filas, res), { diferencia: 500, conResumen: 2, conDiferencia: 1 });
  assert.deepEqual(diferenciaResumenes(filas, []), { diferencia: 0, conResumen: 0, conDiferencia: 0 });
});
