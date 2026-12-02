// tests/scrapers-lidercar.test.mjs — robot de Lidercar (scrapers/lidercar.mjs): mapeo tolerante de artículos y paginado. Sin red.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ??= 'http://supabase.invalid';   // db.mjs las exige al cargar (no se usan)
process.env.SUPABASE_SERVICE_KEY ??= 'sin-uso';
const { mapear, filasDe, leerCatalogo } = await import('../scrapers/lidercar.mjs');

test('mapear: campos como los de PR (precioLista = lista, precioCosto = neto)', () => {
  assert.deepEqual(mapear({ codigo: ' LC-1 ', descripcion: 'FARO DEL. FIAT 128', marca: 'X', rubro: 'Faros', precioLista: '1.234,50', precioCosto: 987.6 }), {
    codigo: 'LC-1', descripcion: 'FARO DEL. FIAT 128', marca: 'X', rubro: 'Faros', origen: null, precio_lista: 1234.5, precio_neto: 987.6, imagen_url: null,
  });
});

test('mapear: nombres distintos (codArticulo, nombre, precioNeto, objetos de marca/rubro)', () => {
  const f = mapear({ codArticulo: 77, nombre: 'ESPEJO', marca: { descripcion: 'VITEL' }, rubro: { nombre: 'Espejos' }, precioLista: 200, precioNeto: 150 });
  assert.equal(f.codigo, '77');
  assert.equal(f.descripcion, 'ESPEJO');
  assert.equal(f.marca, 'VITEL');
  assert.equal(f.rubro, 'Espejos');
  assert.equal(f.precio_lista, 200);
  assert.equal(f.precio_neto, 150);
});

test('mapear: un solo precio → lista y neto iguales (como las planillas)', () => {
  const f = mapear({ codigo: 'A', descripcion: 'B', precio: 500 });
  assert.equal(f.precio_lista, 500);
  assert.equal(f.precio_neto, 500);
});

test('mapear: el precio con el coeficiente de venta del cliente no se toma como costo', () => {
  const f = mapear({ codigo: 'A', descripcion: 'B', precioLista: 100, precioCosto: 80, precioConCoeficiente: 140, precioVenta: 140 });
  assert.equal(f.precio_neto, 80);
  assert.equal(f.precio_lista, 100);
});

test('filasDe: sin ningún precio reconocible → error con los NOMBRES de las claves (nunca los valores)', () => {
  assert.throws(() => filasDe([{ codigo: 'SECRETO-1', descripcion: 'PIEZA', importeRaro: 999 }]), err => {
    assert.match(err.message, /no encontré el precio/);
    assert.match(err.message, /codigo, descripcion, importeRaro/);
    assert.doesNotMatch(err.message, /SECRETO-1|999/);
    return true;
  });
});

test('leerCatalogo: pide todas las páginas que informa la API (totalPage), sin repetir', async () => {
  const pedidas = [];
  const pagina = async n => { pedidas.push(n); return { totalPage: 5, currentPage: n, items: [{ codigo: `P${n}` }, { codigo: `Q${n}` }] }; };
  const items = await leerCatalogo(pagina, { simultaneos: 2 });
  assert.equal(items.length, 10);
  assert.deepEqual([...pedidas].sort(), [1, 2, 3, 4, 5]);
});

test('leerCatalogo: respuesta sin items → error claro (¿sesión vencida?)', async () => {
  await assert.rejects(leerCatalogo(async () => ({ mensaje: 'x' })), /formato inesperado/);
});

test('leerCatalogo: pasada la hora deja de pedir y devuelve lo leído marcado como incompleto', async () => {
  const hasta = Date.now() + 40;
  const pagina = async n => { await new Promise(ok => setTimeout(ok, 15)); if (Date.now() > hasta + 5) throw new Error('timeout'); return { totalPage: 50, items: [{ codigo: `P${n}` }] }; };
  const items = await leerCatalogo(pagina, { simultaneos: 2, hasta });
  assert.ok(items.length > 0 && items.length < 50, `${items.length}`);
  assert.match(items.incompleta, /se cortó por tiempo/);
});
