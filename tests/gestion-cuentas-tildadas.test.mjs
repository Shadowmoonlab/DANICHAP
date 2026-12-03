// Registrar pago eligiendo facturas: suma de tildadas, descuentos en cascada ("10+4") y aplicación exacta.
import test from 'node:test';
import assert from 'node:assert/strict';
import { repartirPago, planPago, leerPcts, pctEfectivo, leerDescuentos, descuentosDe, descuentoPronto } from '../gestion/cuentas-calc.js';

const f = (id, pendiente, fecha = '2026-11-01') => ({ id, pendiente, fecha });

test('la suma de las tildadas es lo que se debe de ellas', () => {
  assert.equal(planPago([f(1, 65000), f(2, 35000)], 0).bruto, 100000);
  assert.equal(planPago([f(1, 65000), f(2, 35000)], 0).neto, 100000);
  assert.equal(planPago([], 0).neto, 0);
});

test('10+4 en cascada: 100.000 → 90.000 → 86.400 (descuento 13.600)', () => {
  assert.deepEqual(leerPcts('10+4'), [10, 4]);
  assert.deepEqual(leerPcts(' 10 + 2,5 '), [10, 2.5]);
  assert.equal(leerPcts('10+'), null);
  assert.equal(leerPcts('10+100'), null);
  assert.equal(pctEfectivo([10, 4]), 13.6);
  const p = planPago([f(1, 100000)], pctEfectivo([10, 4]));
  assert.equal(p.descuento, 13600);
  assert.equal(p.neto, 86400);
});

test('con varias facturas, cada una queda cancelada: pago + descuento = lo que debe; redondeo al centavo', () => {
  const pct = pctEfectivo([10, 4]);
  const rem = [f(1, 65000), f(2, 33333.33), f(3, 0.05)];
  const p = planPago(rem, pct);
  for (const [i, r] of rem.entries()) assert.equal(Math.round((p.filas[i].pago + p.filas[i].descuento) * 100), Math.round(r.pendiente * 100));
  assert.equal(Math.round((p.neto + p.descuento) * 100), Math.round(p.bruto * 100));
  assert.equal(p.filas[0].descuento, 8840);
  assert.equal(p.filas[0].pago, 56160);
  assert.equal(descuentoPronto(33333.33, pct), p.filas[1].descuento);
});

test('aplicación: lo tildado se paga en el orden en que se tildó, no por fecha', () => {
  const rem = [f(2, 500, '2026-11-20'), f(1, 500, '2026-11-01')];
  assert.deepEqual(repartirPago(600, rem, false), { aplicaciones: [{ recepcion_id: 2, monto: 500 }, { recepcion_id: 1, monto: 100 }], aCuenta: 0 });
  assert.equal(repartirPago(600, rem).aplicaciones[0].recepcion_id, 1);   // sin tildar: lo más viejo primero
  assert.equal(repartirPago(1200, rem, false).aCuenta, 200);
});

test('el descuento "10+4" se guarda y se vuelve a leer', () => {
  const { lista, error } = leerDescuentos([{ nombre: 'Contado', pct: '10+4' }, { nombre: 'Solo 5', pct: '5' }]);
  assert.equal(error, null);
  assert.deepEqual(lista, [{ nombre: 'Contado', pct: 13.6, pcts: [10, 4] }, { nombre: 'Solo 5', pct: 5 }]);
  assert.deepEqual(descuentosDe({ descuentos: lista }), lista);
  assert.match(leerDescuentos([{ nombre: 'x', pct: '10+abc' }]).error, /10\+4/);
});
