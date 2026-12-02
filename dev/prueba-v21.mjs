// dev/prueba-v21.mjs — Prueba docs/gestion-v21.sql contra la base LOCAL (sin tocar producción).
// La base local no tiene pg_cron, pg_net ni Vault: se simulan con esquemas de prueba (vault.decrypted_secrets y
// net.http_post que anota el pedido en vez de mandarlo) y se borran al terminar. Lo que NO se puede probar acá:
// que pg_cron dispare a horario y que GitHub acepte el pedido (eso se ve en Supabase con las consultas del archivo).
// Uso: npm run dev (o solo la base) y después  npm run test:v21
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PORTS, PG_SUPERUSER } from './config.mjs';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const SQL = fs.readFileSync(`${RAIZ}docs/gestion-v21.sql`, 'utf8');
const conectar = async () => { const c = new pg.Client({ host: '127.0.0.1', port: PORTS.postgres, database: 'postgres', ...PG_SUPERUSER }); await c.connect(); return c; };
let fallas = 0;
const ok = (cond, texto) => { console.log(`  ${cond ? '✅' : '❌'} ${texto}`); if (!cond) fallas++; };

const db = await conectar();
const avisos = [];
db.on('notice', n => avisos.push(n.message));

// 1. Correr el archivo dos veces: no debe fallar ni duplicar nada
for (const vuelta of [1, 2]) {
  try { await db.query(SQL); ok(true, `gestion-v21.sql corre sin error (vuelta ${vuelta})`); }
  catch (e) { ok(false, `gestion-v21.sql vuelta ${vuelta}: ${e.message}`); }
}
const funciones = await db.query(`select count(*)::int n from pg_proc where proname = 'disparar_precios_diarios'`);
ok(funciones.rows[0].n === 1, 'una sola función disparar_precios_diarios');

// 2. Simulación de Vault y pg_net (solo si la base no los tiene de verdad)
const tieneVault = (await db.query(`select 1 from pg_namespace where nspname = 'vault'`)).rowCount > 0;
const tieneNet = (await db.query(`select 1 from pg_namespace where nspname = 'net'`)).rowCount > 0;
if (tieneVault || tieneNet) throw new Error('Esta base tiene Vault o pg_net de verdad: esta prueba es solo para la base local');
await db.query(`
  create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text);
  create schema net; create table net.llamadas (id bigserial primary key, url text, body jsonb, headers jsonb, timeout_milliseconds int);
  create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
  returns bigint language sql as $$ insert into net.llamadas (url, body, headers, timeout_milliseconds) values (url, body, headers, timeout_milliseconds) returning id $$;`);
try {
  avisos.length = 0;
  const sinToken = await db.query(`select public.disparar_precios_diarios('reintento') as id`);
  ok(sinToken.rows[0].id === null && avisos.some(a => /github_dispatch_token/.test(a)), 'sin token en el Vault: no dispara y avisa');

  await db.query(`insert into vault.decrypted_secrets values ('github_dispatch_token', ' token-de-prueba ')`);
  const r = await db.query(`select public.disparar_precios_diarios('programada') as id`);
  const ll = (await db.query('select * from net.llamadas where id = $1', [r.rows[0].id])).rows[0];
  ok(ll?.url === 'https://api.github.com/repos/Shadowmoonlab/DANICHAP/actions/workflows/precios-diarios.yml/dispatches', 'POST a la API de dispatches del workflow');
  ok(JSON.stringify(ll?.body) === JSON.stringify({ ref: 'main', inputs: { modo: 'programada' } }), 'body: ref main + inputs.modo');
  ok(ll?.headers?.Authorization === 'Bearer token-de-prueba', 'token del Vault, sin espacios, en Authorization');
  ok(ll?.headers?.Accept === 'application/vnd.github+json' && !!ll?.headers?.['User-Agent'] && !!ll?.headers?.['X-GitHub-Api-Version'], 'cabeceras que pide GitHub');

  for (const malo of ['todo', null]) {
    const e = await db.query('select public.disparar_precios_diarios($1)', [malo]).then(() => null, err => err);
    ok(e && /Modo inválido/.test(e.message), `modo ${malo}: rechazado`);
  }
  for (const rol of ['anon', 'authenticated', 'service_role']) {
    const e = await db.query(`set role ${rol}; select public.disparar_precios_diarios('reintento');`).then(() => null, err => err);
    await db.query('reset role');
    ok(e && /permission denied/.test(e.message), `${rol} no puede disparar (permiso denegado)`);
  }
  const def = (await db.query(`select prosecdef, proconfig from pg_proc where proname = 'disparar_precios_diarios'`)).rows[0];
  ok(def.prosecdef && def.proconfig?.includes('search_path=""'), 'SECURITY DEFINER con search_path vacío');
} finally {
  await db.query('drop schema vault cascade; drop schema net cascade');
}

// 3. lock_timeout de 30 s dentro de sincronizar_precios: con la sesión en 1 s, espera a que se libere la fila y guarda
const conf = (await db.query(`select proname, proconfig from pg_proc where proname in ('sincronizar_precios', 'desactivar_ausentes')`)).rows;
ok(conf.length === 2 && conf.every(f => f.proconfig?.includes('lock_timeout=30s')), 'sincronizar_precios y desactivar_ausentes con lock_timeout 30s');
const fila = [{ distribuidor: '_prueba_v21', codigo: 'X1', descripcion: 'PRUEBA', precio_lista: 10, precio_neto: 9 }];
await db.query(`select public.sincronizar_precios($1::jsonb, now())`, [JSON.stringify(fila)]);
const a = await conectar(), b = await conectar();
try {
  await a.query(`begin; update public.precios_distribuidor set descripcion = 'TOMADA' where distribuidor = '_prueba_v21' and codigo = 'X1'`);
  await b.query(`set lock_timeout = '1s'`);   // como la API (8 s), pero más corto para que la prueba sea rápida
  const inicio = Date.now();
  const guardado = b.query(`select public.sincronizar_precios($1::jsonb, now()) as n`, [JSON.stringify([{ ...fila[0], precio_neto: 8 }])]);
  setTimeout(() => a.query('commit'), 3000);
  const r = await guardado.then(x => x.rows[0].n, err => err);
  ok(typeof r === 'number' && Date.now() - inicio >= 2500, `guardado esperó a la otra escritura (${((Date.now() - inicio) / 1000).toFixed(1)} s) y guardó: ${r instanceof Error ? r.message : r}`);
} finally {
  await a.end(); await b.end();
  await db.query(`delete from public.precios_distribuidor where distribuidor = '_prueba_v21'`);
}

await db.end();
console.log(fallas ? `\n❌ ${fallas} fallas` : '\n✅ gestion-v21.sql probado');
process.exit(fallas ? 1 : 0);
