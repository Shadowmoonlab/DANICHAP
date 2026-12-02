// tests/scrapers-sesion.test.mjs — HTTP con cookies de los robots (scrapers/lib/sesion.mjs): tiempo máximo por pedido. Sin red.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { crearSesion } from '../scrapers/lib/sesion.mjs';

let pedidos = 0;
const server = http.createServer((req, res) => {
  pedidos++;
  const demora = Number(new URL(req.url, 'http://x').searchParams.get('demora')) || 0;
  setTimeout(() => { res.writeHead(200); res.end('listo'); }, demora);
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => new Promise(ok => { server.closeAllConnections(); server.close(ok); }));

test('tiempoMs: un pedido pesado puede esperar más que el máximo común', async () => {
  const s = crearSesion(base);
  assert.equal(await s.texto('/?demora=150', { tiempoMs: 2000 }), 'listo');
});

test('tiempoMs + intentos 1: corta a tiempo y no repite el pedido', async () => {
  const s = crearSesion(base);
  pedidos = 0;
  const inicio = Date.now();
  await assert.rejects(s.binario('/?demora=1500', { tiempoMs: 100, intentos: 1 }), /timeout|abort/i);
  assert.ok(Date.now() - inicio < 1000);
  assert.equal(pedidos, 1);
});
