// tests/scrapers-plan.test.mjs — qué robots corre cada tipo de corrida (scrapers/plan.mjs → lista de la matriz del workflow).
// completa: todos (botón "Run workflow") · programada: la de las 06:05 (Supabase), sin repetir los que cargaron bien hace poco ·
// reintento: 12:05 y 18:05, solo los que no cargaron hoy · respaldo: el cron de GitHub (llega tarde), solo lo que falte de hoy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { supabaseFalso } from './supabase-falso.mjs';
import { DISTRIBUIDORES } from '../scrapers/distribuidores.mjs';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const AHORA = '2026-12-02T12:00:00.000Z';   // 09:00 en Argentina
const hace = horas => new Date(Date.parse(AHORA) - horas * 3600_000).toISOString();
const ACTIVOS = DISTRIBUIDORES.filter(d => d.activo && fs.existsSync(path.join(RAIZ, 'scrapers', `${d.archivo}.mjs`))).map(d => d.slug);
const run = (distribuidor, horas, extra = {}) => ({ distribuidor, inicio: hace(horas + 0.05), fin: hace(horas), ok: true, error: null, ...extra });

async function plan(modo, { runs = [], resumenes = [], fallas = [], env = {} } = {}) {
  const sb = await supabaseFalso({ runs, resumenes, fallas });
  const salida = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-')), 'out');
  const r = await new Promise(ok => {
    const hijo = spawn(process.execPath, ['scrapers/plan.mjs'], { cwd: RAIZ, env: { ...process.env, MODO: modo, SOLO_PENDIENTES: '', FORZAR: '',
      SUPABASE_URL: sb.url, SUPABASE_SERVICE_KEY: 'k', GITHUB_OUTPUT: salida, PLAN_AHORA: AHORA, ...env } });
    let log = '';
    hijo.stdout.on('data', d => { log += d; });
    hijo.stderr.on('data', d => { log += d; });
    hijo.on('close', codigo => ok({ codigo, log }));
  });
  await sb.cerrar();
  const linea = fs.readFileSync(salida, 'utf8').split('\n').find(l => l.startsWith('lista='));
  const lista = JSON.parse(linea.slice(6));
  return { ...r, lista, robots: lista.filter(d => d.robot).map(d => d.slug), resumenes: lista.filter(d => d.resumen).map(d => d.resumen), sb };
}

test('completa (botón): todos los robots activos, con sus resúmenes de cuenta', async () => {
  const p = await plan('completa', { runs: ACTIVOS.map(d => run(d, 0.5)) });
  assert.deepEqual(p.robots.sort(), [...ACTIVOS].sort());
  assert.deepEqual(p.resumenes.sort(), ['resumen-cromosol', 'resumen-distrisuper', 'resumen-rida']);
});

test('programada (06:05): no repite los que cargaron bien en las últimas 3 horas', async () => {
  const p = await plan('programada', { runs: [run('dm', 1), run('otero', 5), run('fal', 1, { ok: false, error: 'HTTP 500' })] });
  assert.ok(!p.robots.includes('dm'));
  assert.ok(p.robots.includes('otero'));
  assert.ok(p.robots.includes('fal'));
});

test('reintento: solo los que no cargaron hoy; clave rechazada no se vuelve a probar', async () => {
  const p = await plan('reintento', { runs: [
    run('dm', 2), run('otero', 2, { ok: false, error: 'Lista incompleta: no pude contar los activos' }),
    run('goicoechea', 2, { ok: false, error: 'Login rechazado: revisar' }),
  ] });
  assert.ok(!p.robots.includes('dm'));
  assert.ok(p.robots.includes('otero'));
  assert.ok(!p.robots.includes('goicoechea'));
  assert.ok(p.robots.includes('prautopartes'));   // no corrió hoy
});

test('respaldo (cron de GitHub atrasado): si todo cargó hoy y los resúmenes están, no corre nada', async () => {
  const p = await plan('respaldo', { runs: ACTIVOS.map(d => run(d, 2.5)),
    resumenes: [{ proveedor: 'cromosol', fecha_lectura: hace(2.4) }, { proveedor: 'distrisuper', fecha_lectura: hace(2.4) }, { proveedor: 'rida', fecha_lectura: hace(2.4) }] });
  assert.deepEqual(p.lista, []);
});

test('respaldo: la corrida de ayer a la tarde no cuenta como "ya cargó hoy"', async () => {
  const p = await plan('respaldo', { runs: [run('dm', 12)] });   // 21:00 de ayer en Argentina
  assert.ok(p.robots.includes('dm'));
});

test('resumen pendiente con el robot ya al día: entra solo el resumen (sin repetir el robot)', async () => {
  const p = await plan('respaldo', { runs: ACTIVOS.map(d => run(d, 1)), resumenes: [{ proveedor: 'distrisuper', fecha_lectura: hace(1) }, { proveedor: 'rida', fecha_lectura: hace(1) }] });
  assert.deepEqual(p.lista, [{ slug: 'cromosol', archivo: 'cromosol', robot: false, resumen: 'resumen-cromosol' }]);
});

test('reintento sin poder leer scraper_runs: no corre ninguno (repetir todos es peor que esperar)', async () => {
  const p = await plan('reintento', { fallas: [{ ruta: /^scraper_runs\?select/, veces: 9, status: 503 }] });
  assert.deepEqual(p.lista, []);
});

test('cierra las corridas que quedaron abiertas (ok=null) como fallidas con un error legible', async () => {
  const p = await plan('completa', { runs: [{ id: 7, distribuidor: 'goicoechea', inicio: hace(1.5), fin: null, ok: null, error: null }] });
  const r = p.sb.runs.find(x => x.id === 7);
  assert.equal(r.ok, false);
  assert.match(r.error, /cortada/);
});

test('SOLO_PENDIENTES=true sin MODO sigue funcionando como reintento', async () => {
  const p = await plan('', { runs: [run('dm', 2)], env: { SOLO_PENDIENTES: 'true' } });
  assert.ok(!p.robots.includes('dm'));
  assert.ok(p.robots.includes('otero'));
});
