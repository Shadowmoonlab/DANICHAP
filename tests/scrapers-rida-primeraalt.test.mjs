// tests/scrapers-rida-primeraalt.test.mjs — robots de RIDA (+ resumen de cuenta) y La Primera Alternativa. Sin red.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ??= 'http://supabase.invalid';   // db.mjs las exige al cargar (no se usan)
process.env.SUPABASE_SERVICE_KEY ??= 'sin-uso';
const { filasDe } = await import('../scrapers/rida.mjs');
const { resumenDeCuenta } = await import('../scrapers/resumen-rida.mjs');
const { camposDeLogin, mirarLista } = await import('../scrapers/primeraalternativa.mjs');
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
