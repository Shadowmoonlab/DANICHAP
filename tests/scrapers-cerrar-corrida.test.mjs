// tests/scrapers-cerrar-corrida.test.mjs — paso "Registrar falla" del workflow (scrapers/cerrar-corrida.mjs): si el trabajo
// de un robot terminó mal (se cayó, lo cortó el tiempo, GitHub lo canceló) y el robot no llegó a registrarlo, queda ok=false.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { supabaseFalso } from './supabase-falso.mjs';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const hace = min => new Date(Date.now() - min * 60_000).toISOString();

async function cerrar(slug, runs, { fallas = [], env = {} } = {}) {
  const sb = await supabaseFalso({ runs, fallas });
  const codigo = await new Promise(ok => spawn(process.execPath, ['scrapers/cerrar-corrida.mjs', slug],
    { cwd: RAIZ, env: { ...process.env, SUPABASE_URL: sb.url, SUPABASE_SERVICE_KEY: 'k', INICIO_TRABAJO: hace(5), ...env } }).on('close', ok));
  await sb.cerrar();
  return { codigo, runs: sb.runs };
}

test('corrida abierta del trabajo (ok=null): queda ok=false con un error legible', async () => {
  const { codigo, runs } = await cerrar('goicoechea', [{ id: 1, distribuidor: 'goicoechea', inicio: hace(3), fin: null, ok: null, error: null }]);
  assert.equal(codigo, 0);
  assert.equal(runs[0].ok, false);
  assert.ok(runs[0].fin);
  assert.match(runs[0].error, /no llegó a registrar/);
});

test('el robot ni llegó a abrir su corrida: se registra una fallida', async () => {
  const { runs } = await cerrar('dm', [{ id: 1, distribuidor: 'dm', inicio: hace(600), fin: hace(598), ok: true, error: null }]);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].distribuidor, 'dm');
  assert.equal(runs[1].ok, false);
  assert.ok(runs[1].inicio && runs[1].fin);
});

test('el robot ya registró su resultado: no se toca nada', async () => {
  const { runs } = await cerrar('otero', [{ id: 1, distribuidor: 'otero', inicio: hace(3), fin: hace(1), ok: false, error: 'Lista incompleta: x' }]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].error, 'Lista incompleta: x');
});

test('la base no contesta la primera vez: reintenta y la corrida queda cerrada', async () => {
  const { codigo, runs } = await cerrar('dm', [{ id: 1, distribuidor: 'dm', inicio: hace(2), fin: null, ok: null, error: null }],
    { fallas: [{ ruta: /^scraper_runs/, metodo: 'PATCH', veces: 1, status: 503 }] });
  assert.equal(codigo, 0);
  assert.equal(runs[0].ok, false);
});

test('una corrida anterior del mismo robot (antes de que arrancara este trabajo) no tapa la falla de este', async () => {
  const { runs } = await cerrar('dm', [{ id: 1, distribuidor: 'dm', inicio: hace(9), fin: hace(8), ok: true, error: null }]);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].ok, false);
});

test('el robot ya registró OK en este trabajo: no marca nada como fallido ni agrega filas (aunque quede otra abierta)', async () => {
  const inicio = hace(3);
  const { codigo, runs } = await cerrar('fal', [
    { id: 1, distribuidor: 'fal', inicio, fin: hace(1), ok: true, productos: 1494, error: null },
    { id: 2, distribuidor: 'fal', inicio, fin: null, ok: null, error: null },
  ]);
  assert.equal(codigo, 0);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].ok, true);
  assert.equal(runs[1].ok, null);
});
