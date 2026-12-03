// tests/scrapers-rida-primeraalt.test.mjs — robots de RIDA (+ resumen de cuenta) y La Primera Alternativa. Sin red.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ??= 'http://supabase.invalid';   // db.mjs las exige al cargar (no se usan)
process.env.SUPABASE_SERVICE_KEY ??= 'sin-uso';
const { filasDe, traerCatalogo } = await import('../scrapers/rida.mjs');
const { resumenDeCuenta } = await import('../scrapers/resumen-rida.mjs');
const { camposDeLogin, mirarLista, mirarReporte, pedirReporte } = await import('../scrapers/primeraalternativa.mjs');
const { DISTRIBUIDORES } = await import('../scrapers/distribuidores.mjs');

test('RIDA filasDe: precio = lista = neto, imagen relativa a URL absoluta', () => {
  const [f] = filasDe({ data: [{ codigo: ' R1 ', descripcion: 'BUJIA', marca: 'NGK', rubro: 'Encendido', precio: '1.234,50', imagen: '/img/a.jpg' }] });
  assert.deepEqual(f, { codigo: 'R1', descripcion: 'BUJIA', marca: 'NGK', rubro: 'Encendido', precio_lista: 1234.5, precio_neto: 1234.5,
    imagen_url: 'https://todorepuestosdistr.com/img/a.jpg' });
});

test('RIDA filasDe: sin precio → error con las CLAVES del primer artículo, nunca los valores', () => {
  assert.throws(() => filasDe({ data: [{ codigo: 'SECRETO', descripcion: 'X', importe: 5 }] }), err => {
    assert.match(err.message, /codigo, descripcion, importe/);
    assert.doesNotMatch(err.message, /SECRETO/);
    return true;
  });
  assert.throws(() => filasDe({ error: 'x' }), /formato inesperado \(claves: error\)/);
});

test('RIDA resumen: saldo_cc y facturas pendientes normalizadas', () => {
  const r = resumenDeCuenta({ cliente: { saldo_cc: '1500.5', cuit: '20-1', razon_social: 'SECRETA' },
    facturas_pendientes: [{ tipo: 'fc a', numero: '0001-123', fecha: '2026-11-02T03:00:00Z', total: 1000, saldo: 600, vencimiento: '2026-12-02' }] });
  assert.equal(r.saldo, 1500.5);
  assert.deepEqual(r.detalle, [{ tipo: 'FC A', numero: '0001-123', comprobante: 'fc a 0001-123', fecha: '2026-11-02', vence: '2026-12-02', total: 1000, saldo: 600 }]);
  assert.doesNotMatch(JSON.stringify(r), /SECRETA|20-1/);
  assert.throws(() => resumenDeCuenta({ cliente: {}, otra: 1 }), /no trae cliente\.saldo_cc \(claves: cliente, otra\)/);
});

test('Primera Alternativa: campos del login Django y error sin valores si no reconoce el formulario', () => {
  const f = camposDeLogin('<form><input type="hidden" name="csrfmiddlewaretoken" value="T"><input name="user"><input type="password" name="clave"></form>');
  assert.deepEqual(f, { csrf: 'T', usuario: 'user', clave: 'clave' });
  assert.throws(() => camposDeLogin('<input name="q">'), /no reconozco el formulario \(campos: q:text\)/);
});

test('Primera Alternativa mirarLista: link a Excel, PDF solo, tabla y títulos', () => {
  assert.deepEqual(mirarLista('<a href="/media/lista.xlsx?x=1">Bajar</a><a href="/c">c</a>').planillas, ['/media/lista.xlsx?x=1']);
  const solo = mirarLista('<a href="/media/lista.pdf">PDF</a>');
  assert.equal(solo.archivos.length, 1);
  assert.equal(solo.planillas.length, 0);
  const t = mirarLista('<table><tr><th>Cod</th><th> Precio </th></tr><tr><td>A</td><td>1</td></tr></table>');
  assert.equal(t.tabla, true);
  assert.deepEqual(t.titulos, ['Cod', 'Precio']);
});

test('distribuidores: rida activo con resumen y primeraalternativa activa', () => {
  const por = s => DISTRIBUIDORES.find(d => d.slug === s);
  assert.equal(por('rida').activo, true);
  assert.equal(por('rida').resumen, 'resumen-rida');
  assert.equal(por('primeraalternativa').activo, true);
});

// Catálogo ficticio de `n` artículos; el sitio de prueba corta cada respuesta en `tope`
const articulos = (desde, hasta) => Array.from({ length: Math.max(0, hasta - desde) }, (_, i) => ({ codigo: `T${desde + i}`, precio: 1 }));
const sitio = (n, tope, param, extra = () => ({})) => async ruta => {
  const q = new URL(ruta, 'http://x/').searchParams;
  const pagina = param === 'offset' ? Math.floor(Number(q.get('offset') ?? 0) / tope) + 1 : Number(q.get(param) ?? 1);
  return { data: articulos((pagina - 1) * tope, Math.min(n, pagina * tope)), ...extra(pagina) };
};

test('RIDA traerCatalogo: encuentra el parámetro (page / pagina / offset) y junta todas las páginas', async () => {
  for (const param of ['page', 'pagina', 'offset']) {
    const r = await traerCatalogo(sitio(2500, 1000, param));
    assert.equal(r.data.length, 2500, param);
    assert.equal(new Set(r.data.map(a => a.codigo)).size, 2500, param);
  }
});

test('RIDA traerCatalogo: usa total / last_page si la respuesta los trae, y no pide de más', async () => {
  let pedidos = 0;
  const con = sitio(2000, 1000, 'page', () => ({ total: 2000 }));
  const r = await traerCatalogo(ruta => { pedidos++; return con(ruta); });
  assert.equal(r.data.length, 2000);
  assert.equal(pedidos, 2);   // 1ª + 2ª página; con total alcanzado no pide una 3ª vacía
  assert.equal((await traerCatalogo(sitio(1500, 1000, 'page', () => ({ meta: { last_page: 2 } })))).data.length, 1500);
});

test('RIDA traerCatalogo: catálogo chico (sin corte) y sitio sin paginación', async () => {
  assert.equal((await traerCatalogo(async () => ({ data: articulos(0, 300) }))).data.length, 300);
  // Corte en 1000 y ninguna estrategia trae códigos nuevos: error legible, sin valores
  await assert.rejects(traerCatalogo(async () => ({ data: articulos(0, 1000) })), /1000 artículos.*ninguna paginación probó funcionar.*page/);
});

test('Primera Alternativa mirarReporte: link de descarga por palabra clave, formulario que no es el login', () => {
  assert.equal(mirarReporte('<a href="/ver_carrito/">c</a><a href="/reporte_productos/descargar">x</a>').descarga, '/reporte_productos/descargar');
  assert.equal(mirarReporte('<a href="/a/lista.xlsx">x</a>').descarga, '/a/lista.xlsx');
  const f = mirarReporte('<form method="post" action="/reporte_productos"><input type="hidden" name="csrfmiddlewaretoken" value="T"><input type="hidden" name="formato" value="csv"><input type="submit" name="ok"></form>').form;
  assert.deepEqual(f, { accion: '/reporte_productos', metodo: 'POST', campos: { csrfmiddlewaretoken: 'T', formato: 'csv' } });
  assert.equal(mirarReporte('<form><input type="password" name="p"></form>').form, undefined);
});

test('Primera Alternativa pedirReporte: prueba primero con barra final y, si da 404, sin barra', async () => {
  const sesion = estados => { const pedidos = []; return { pedidos, pedir: async ruta => { pedidos.push(ruta); return { status: estados[ruta] ?? 404 }; } }; };
  const a = sesion({ '/reporte_productos/': 200 });
  assert.equal((await pedirReporte(a)).status, 200);
  assert.deepEqual(a.pedidos, ['/reporte_productos/']);
  const b = sesion({ '/reporte_productos': 200 });
  assert.equal((await pedirReporte(b)).status, 200);
  assert.deepEqual(b.pedidos, ['/reporte_productos/', '/reporte_productos']);
});
