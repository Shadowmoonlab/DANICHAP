// tests/scrapers-explorar.test.mjs — explorador: por defecto publica solo la ESTRUCTURA de lo que carga el sitio
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clavesJson } from '../scrapers/lib/estructura.mjs';

test('clavesJson: solo los nombres de las claves (con [] en las listas), nunca los valores', () => {
  const cuerpo = JSON.stringify({ data: [{ cliente: 'RAZON SOCIAL SA', saldo: 123456, items: [{ codigo: 'A1' }] }, { cliente: 'X', extra: null }], ok: true });
  const claves = clavesJson(cuerpo);
  assert.deepEqual(claves, ['data', 'data[].cliente', 'data[].extra', 'data[].items', 'data[].items[].codigo', 'data[].saldo', 'ok']);
  assert.ok(!JSON.stringify(claves).includes('RAZON') && !JSON.stringify(claves).includes('123456'));
});

test('clavesJson: claves que parecen datos (códigos, mails, nombres) quedan como * y el tope se marca', () => {
  assert.deepEqual(clavesJson(JSON.stringify({ porCodigo: { 'AB123': 1, 'cliente@mail.com': 2, 'JUAN PEREZ': 3 } })), ['porCodigo', 'porCodigo.*']);
  const muchas = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`campo${'x'.repeat(i % 26)}${String.fromCharCode(97 + (i % 26))}${'y'.repeat(Math.floor(i / 26))}`, 1]));
  assert.equal(clavesJson(JSON.stringify(muchas)).at(-1), '… (cortado en 300 claves)');
});

test('clavesJson: lo que no es JSON (HTML, texto) no se publica', () => {
  assert.equal(clavesJson('<html><body>Saldo $ 1.000</body></html>'), null);
  assert.deepEqual(clavesJson('[1, 2]'), []);
});
