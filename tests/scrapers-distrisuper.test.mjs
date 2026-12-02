// tests/scrapers-distrisuper.test.mjs — robot de Distrisuper: descuento del cliente, sin red
import { test } from 'node:test';
import assert from 'node:assert/strict';

// db.mjs exige estas variables al cargar (no se usan); el robot no corre al importarlo (esPrincipal)
process.env.SUPABASE_URL ??= 'http://supabase.invalid';
process.env.SUPABASE_SERVICE_KEY ??= 'sin-uso';
const { descuentosDelCliente } = await import('../scrapers/distrisuper.mjs');

test('descuentosDelCliente: general y por marca, como los manda /lupa/clients', () => {
  const d = descuentosDelCliente({ data: [{ general_discount: '15', BrandClientsDiscounts: [{ brand_code: 7, percentage: '20' }] }] });
  assert.equal(d.general, 15);
  assert.equal(d.porMarca.get('7'), 20);
  assert.equal(descuentosDelCliente({ data: { general_discount: 0 } }).general, 0);   // sin descuento de verdad: 0
});

test('descuentosDelCliente: sin el dato no guarda costos sin descuento (corta con error legible)', () => {
  assert.throws(() => descuentosDelCliente(null), /descuento del cliente/);
  assert.throws(() => descuentosDelCliente({ data: [] }), /descuento del cliente/);
  assert.throws(() => descuentosDelCliente({ data: [{ descuento_general: 15 }] }), /descuento del cliente/);   // el sitio renombró el campo
  assert.throws(() => descuentosDelCliente({ data: [{ general_discount: 100 }] }), /descuento del cliente/);
  assert.throws(() => descuentosDelCliente({ data: [{ general_discount: 10, BrandClientsDiscounts: [{ brand_code: 7, percentage: 'x' }] }] }), /descuento de la marca 7/);
});
