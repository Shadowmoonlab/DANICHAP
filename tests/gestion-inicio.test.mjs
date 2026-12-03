// tests/gestion-inicio.test.mjs — cálculos de la pestaña Inicio (gestion/inicio-calc.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  variacion, textoVariacion, ticketPromedio, resumenHoy, ventasPorDia, ultimos30, restarDias,
  cajaPorMedio, topArticulos, resumenFiado, fiadoMasViejo, resumenDeuda, resumenRobots,
} from '../gestion/inicio-calc.js';

test('variación en %: sube, baja, igual y sin base de comparación', () => {
  assert.deepEqual(variacion(120, 100), { tipo: 'sube', pct: 20 });
  assert.deepEqual(variacion(75, 100), { tipo: 'baja', pct: -25 });
  assert.deepEqual(variacion(100, 100), { tipo: 'igual', pct: 0 });
  assert.deepEqual(variacion(100.2, 100), { tipo: 'igual', pct: 0 });   // 0,2% no es una suba que se vea
  assert.deepEqual(variacion(500, 0), { tipo: 'nuevo', pct: null });    // la semana pasada no vendió: no hay % que calcular
  assert.deepEqual(variacion(0, 0), { tipo: 'sin-dato', pct: null });
  assert.deepEqual(variacion(0, 100), { tipo: 'baja', pct: -100 });
  assert.deepEqual(variacion('120', '100'), { tipo: 'sube', pct: 20 });  // la base devuelve numeric como texto
});

test('texto de la variación', () => {
  assert.equal(textoVariacion(variacion(120, 100)), '▲ 20%');
  assert.equal(textoVariacion(variacion(75, 100)), '▼ 25%');
  assert.equal(textoVariacion(variacion(100, 100)), '= igual');
  assert.equal(textoVariacion(variacion(5, 0)), '▲ nuevo');
  assert.equal(textoVariacion(variacion(0, 0)), '');
});

test('ticket promedio: total / ventas, 0 si no hubo ventas', () => {
  assert.equal(ticketPromedio(30000, 4), 7500);
  assert.equal(ticketPromedio(100, 3), 33.33);
  assert.equal(ticketPromedio(0, 0), 0);
  assert.equal(ticketPromedio(500, 0), 0);
});

test('restarDias cruza meses y años', () => {
  assert.equal(restarDias('2026-12-03', 7), '2026-11-26');
  assert.equal(restarDias('2026-01-02', 3), '2025-12-30');
  assert.equal(restarDias('2026-03-01', 1), '2026-02-28');
});

const FILAS = [
  { periodo: '2026-11-26', cant_ventas: 5, ventas: '50000.00', ganancia: '20000.00' },   // jueves pasado
  { periodo: '2026-12-02', cant_ventas: 9, ventas: '99999.00', ganancia: '1.00' },        // ayer: no cuenta
  { periodo: '2026-12-03', cant_ventas: 6, ventas: '66000.00', ganancia: '30000.00' },
];

test('hoy contra el mismo día de la semana pasada (no contra ayer)', () => {
  const r = resumenHoy(FILAS, '2026-12-03');
  assert.deepEqual([r.ventas.valor, r.ventas.anterior, r.ventas.v.pct], [66000, 50000, 32]);
  assert.deepEqual([r.ganancia.valor, r.ganancia.anterior, r.ganancia.v.pct], [30000, 20000, 50]);
  assert.deepEqual([r.cantidad.valor, r.cantidad.anterior, r.cantidad.v.pct], [6, 5, 20]);
  assert.deepEqual([r.ticket.valor, r.ticket.anterior, r.ticket.v.pct], [11000, 10000, 10]);
});

test('hoy sin ventas todavía: todo en 0 y baja del 100%', () => {
  const r = resumenHoy([FILAS[0]], '2026-12-03');
  assert.equal(r.ventas.valor, 0);
  assert.equal(r.ticket.valor, 0);
  assert.equal(r.ventas.v.pct, -100);
  assert.equal(resumenHoy([], '2026-12-03').ventas.v.tipo, 'sin-dato');
  assert.equal(resumenHoy(undefined, '2026-12-03').ventas.valor, 0);
});

test('ventas por día: 30 días seguidos, los días sin ventas valen 0', () => {
  const s = ventasPorDia(FILAS, '2026-12-03');
  assert.equal(s.length, 30);
  assert.deepEqual([s[0].fecha, s[29].fecha], ['2026-11-04', '2026-12-03']);
  assert.equal(s.at(-1).total, 66000);
  assert.equal(s.at(-2).total, 99999);
  assert.equal(s.at(-3).total, 0);
  assert.equal(s.find(d => d.fecha === '2026-11-26').total, 50000);
});

test('últimos 30 días contra los 30 anteriores', () => {
  const filas = [
    { periodo: '2026-12-03', ventas: 300 }, { periodo: '2026-11-04', ventas: 100 },   // dentro de los 30 (4/11 es el primero)
    { periodo: '2026-11-03', ventas: 200 }, { periodo: '2026-10-05', ventas: 200 },   // los 30 anteriores (5/10 al 3/11)
    { periodo: '2026-10-04', ventas: 9999 },                                           // más viejo: no cuenta
  ];
  const u = ultimos30(filas, '2026-12-03');
  assert.equal(u.total, 400);
  assert.equal(u.anterior, 400);
  assert.equal(u.v.tipo, 'igual');
  assert.equal(u.max, 300);
  assert.equal(u.serie.length, 30);
});

test('caja del día: efectivo, transferencia, tarjetas juntas y fiado aparte', () => {
  const caja = cajaPorMedio([
    { medio: 'efectivo', ventas: 1000, cobros: 500, gastos: 300 },
    { medio: 'debito', ventas: 200 }, { medio: 'credito', ventas: 300, cobros: 50 },
    { medio: 'transferencia', ventas: 700 },
  ], 4000);
  assert.deepEqual(caja.map(c => [c.clave, c.monto]), [['efectivo', 1500], ['transferencia', 700], ['tarjeta', 550], ['fiado', 4000]]);
  assert.deepEqual(cajaPorMedio([], 0).map(c => c.monto), [0, 0, 0, 0]);
});

test('top de artículos por ganancia: suma por artículo, ignora los sin costo', () => {
  const top = topArticulos([
    { codigo: 'A1', descripcion: 'Filtro', cantidad: 2, precio_unit: 100, costo_unit: 60 },   // 80
    { codigo: 'a1', descripcion: 'Filtro', cantidad: 1, precio_unit: 100, costo_unit: 70 },   // 30 (mismo código, otra mayúscula)
    { codigo: 'B2', descripcion: 'Bujía', cantidad: 10, precio_unit: 50, costo_unit: 45 },    // 50
    { codigo: 'C3', descripcion: 'Sin costo', cantidad: 5, precio_unit: 999, costo_unit: null },
    { codigo: null, descripcion: 'Aceite', cantidad: 1, precio_unit: 500, costo_unit: 100 },  // 400, sin código: va por descripción
  ]);
  assert.deepEqual(top.map(t => [t.descripcion, t.ganancia, t.cantidad]), [['Aceite', 400, 1], ['Filtro', 110, 3], ['Bujía', 50, 10]]);
  assert.equal(topArticulos(Array.from({ length: 9 }, (_, i) => ({ codigo: `x${i}`, descripcion: 'x', cantidad: 1, precio_unit: 10 + i, costo_unit: 1 }))).length, 5);
  assert.deepEqual(topArticulos(null), []);
});

test('fiado: total a cobrar y los 5 que más deben', () => {
  const r = resumenFiado([
    { nombre: 'A', saldo: '100' }, { nombre: 'B', saldo: '900' }, { nombre: 'C', saldo: '0' }, { nombre: 'D', saldo: '-50' },
    { nombre: 'E', saldo: '300' }, { nombre: 'F', saldo: '10' }, { nombre: 'G', saldo: '20' }, { nombre: 'H', saldo: '30' },
  ]);
  assert.equal(r.total, 1360);
  assert.equal(r.cantidad, 6);
  assert.deepEqual(r.top.map(c => c.nombre), ['B', 'E', 'A', 'H', 'G']);
});

test('fiado más viejo: lo pagado cancela primero lo más viejo', () => {
  const fiados = [
    { total: 100, created_at: '2026-09-01T10:00:00Z' }, { total: 200, created_at: '2026-10-01T10:00:00Z' },
    { total: 50, created_at: '2026-11-20T10:00:00Z' },
  ];
  assert.equal(fiadoMasViejo(fiados, 350), '2026-09-01T10:00:00Z');   // no pagó nada
  assert.equal(fiadoMasViejo(fiados, 250), '2026-10-01T10:00:00Z');   // pagó 100: el de septiembre está saldado
  assert.equal(fiadoMasViejo(fiados, 30), '2026-11-20T10:00:00Z');
  assert.equal(fiadoMasViejo(fiados, 0), null);
  assert.equal(fiadoMasViejo([], 100), null);
});

test('deuda con proveedores: total, vencido y top', () => {
  const r = resumenDeuda([
    { proveedor: 'a', saldo: '1000', vencido_30: '100', vencido_60: '50', vencido_mas: '0' },
    { proveedor: 'b', saldo: '5000', vencido_30: '0', vencido_60: '0', vencido_mas: '700' },
    { proveedor: 'c', saldo: '0' }, { proveedor: 'd', saldo: '-200' },   // sin deuda o saldo a favor: no suma
  ]);
  assert.equal(r.total, 6000);
  assert.equal(r.vencido, 850);
  assert.deepEqual(r.top.map(f => [f.proveedor, f.vencido]), [['b', 700], ['a', 150]]);
});

test('robots: cuántos actualizaron hoy y cuáles fallaron', () => {
  const activos = [{ slug: 'dm', nombre: 'DM' }, { slug: 'pr', nombre: 'PR' }, { slug: 'gs', nombre: 'GS' }, { slug: 'lc' }];
  const r = resumenRobots(activos, [
    { distribuidor: 'dm', inicio: '2026-12-03T06:00:00Z', ok: true },
    { distribuidor: 'pr', inicio: '2026-12-03T06:00:00Z', ok: true },
    { distribuidor: 'pr', inicio: '2026-12-03T12:00:00Z', ok: false },   // PR: bien a la mañana, falló después
    { distribuidor: 'gs', inicio: '2026-12-03T06:00:00Z', ok: false },
    { distribuidor: 'gs', inicio: '2026-12-03T12:00:00Z', ok: null },    // todavía corriendo: no es error
    { distribuidor: 'otro', inicio: '2026-12-03T06:00:00Z', ok: false },  // no es un robot activo
  ]);
  assert.deepEqual(r, { activos: 4, actualizaron: 2, fallaron: ['PR', 'GS'] });
  assert.deepEqual(resumenRobots([], []), { activos: 0, actualizaron: 0, fallaron: [] });
});
