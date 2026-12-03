// dev/prueba-robots.mjs — Prueba de carga de los robots contra la base LOCAL, antes de subir cambios.
// Corre los 10 robots a la vez con volumen real (DM 32.370, Goicoechea 70.459, PR 28.620, Distrisuper 25.116,
// Del Viso 11.859, Otero 6.000, Fal 1.612, Lidercar 3.000, RIDA 2.500, La Primera Alternativa 3.000), con los sitios simulados (dev/mock-distribuidores.mjs):
// carga, actualización con todos los precios cambiados, una igual a la anterior (no debe escribir nada), lectura cortada,
// la base que no contesta el primer conteo (se reintenta en la misma corrida), PR cortado por tiempo (guarda lo leído y
// queda fallido) y Goicoechea colgado (el tope ROBOT_TIEMPO_MAX_S lo corta con ok=false y el motivo, nunca ok=null).
// Igual que producción, la API corta las esperas por filas tomadas a los 8 s (lock_timeout del rol authenticator).
// Con --estricto los guardados de los robots se cortan a los 200 ms (en vez de 5 min, como en producción tras
// docs/robots-conservar-datos.sql): imita una base mucho más lenta y obliga a partir lotes.
// Uso: npm run dev (en otra terminal) y después  npm run test:robots  [-- --estricto] [--sin-sql-nuevo]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PORTS, PG_SUPERUSER } from './config.mjs';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const ENV = `${RAIZ}.dev/supabase.env`;
// Los robots activos con sitio simulado, a la vez, como en GitHub Actions
const ROBOTS = ['dm', 'pr', 'goicoechea', 'distrisuper', 'otero', 'fal', 'delviso', 'lidercar', 'rida', 'primeraalternativa'];
const SLUG = { pr: 'prautopartes' };   // el resto: robot = slug
const estricto = process.argv.includes('--estricto');

if (!fs.existsSync(ENV)) {
  console.error('Falta .dev/supabase.env: primero corré "npm run dev" en otra terminal.');
  process.exit(1);
}

async function sql(...consultas) {
  const c = new pg.Client({ host: '127.0.0.1', port: PORTS.postgres, database: 'postgres', ...PG_SUPERUSER });
  await c.connect();
  let ultimo;
  try { for (const q of consultas) ultimo = await c.query(q); } finally { await c.end(); }
  return ultimo?.rows;
}
// Bytes de WAL escritos desde `desde` (cuánto escribió la base: en el plan gratis el disco tiene cupo por ráfagas)
const walActual = async () => (await sql('select pg_current_wal_lsn()::text as l'))[0].l;
const walDesde = async desde => Number((await sql(`select pg_wal_lsn_diff(pg_current_wal_lsn(), '${desde}')::bigint as d`))[0].d);

// --sin-sql-nuevo: como una base de producción donde todavía no se corrió docs/robots-sincronizar.sql
// --sin-v21b: con el sincronizar_precios de antes de gestion-v21b.sql (bloqueaba y reescribía las filas sin cambios)
const sinSqlNuevo = process.argv.includes('--sin-sql-nuevo');
const sinV21b = process.argv.includes('--sin-v21b');
const SQL_NUEVO = fs.readFileSync(`${RAIZ}docs/robots-sincronizar.sql`, 'utf8');
const SQL_V21B = fs.readFileSync(`${RAIZ}docs/gestion-v21b.sql`, 'utf8');
await sql(...(sinSqlNuevo
  ? ['drop function if exists public.sincronizar_precios(jsonb, timestamptz)', 'drop function if exists public.desactivar_ausentes(text, text[])']
  : sinV21b ? [SQL_NUEVO] : [SQL_NUEVO, SQL_V21B]), `notify pgrst, 'reload schema'`);

// Igual que producción: la API corta a los 8 s y los robots (service_role) tienen su propio límite.
// Se cierran las conexiones de la API para que tomen la configuración.
await sql(`alter role authenticator set statement_timeout = '8s'`, `alter role authenticator set lock_timeout = '8s'`,
  `alter role service_role set statement_timeout = '${estricto ? '200ms' : '5min'}'`,
  `select pg_terminate_backend(pid) from pg_stat_activity where usename = 'authenticator'`);
// PostgREST tarda unos segundos en reconectarse: esperar a que responda
process.loadEnvFile(ENV);
const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
for (let i = 0; i < 60; i++) {
  await new Promise(ok => setTimeout(ok, 1000));
  const r = await fetch(`${SUPABASE_URL}/rest/v1/scraper_runs?limit=1`,
    { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` } }).catch(() => null);
  if (r?.ok) break;
}

function correr(robot, vuelta) {
  return new Promise(ok => {
    const inicio = Date.now();
    const hijo = spawn(process.execPath, ['--env-file', ENV, '--import', new URL('./mock-distribuidores.mjs', import.meta.url).href,
      `scrapers/${robot}.mjs`], {
      cwd: RAIZ,
      env: { ...process.env, PRUEBA_VUELTA: String(vuelta.ajuste), PRUEBA_CORTE: vuelta.corte ? '1' : '', ...vuelta.env, GOICOECHEA_USER: 'u', GOICOECHEA_PASSWORD: 'p',
             PR_USER: 'u', PR_PASSWORD: 'p', DISTRISUPER_USER: 'u', DISTRISUPER_PASSWORD: 'p', FAL_USER: 'u', FAL_PASSWORD: 'p',
             DM_EMAIL: 'u', DM_PASSWORD: 'p', OTERO_USER: 'u', OTERO_PASSWORD: 'p', DELVISO_USER: 'u', DELVISO_PASSWORD: 'p',
             LIDERCAR_USER: 'u', LIDERCAR_PASSWORD: 'p', RIDA_USER: 'u', RIDA_PASSWORD: 'p',
             PRIMERAALT_USER: 'u', PRIMERAALT_PASSWORD: 'p' },
    });
    let salida = '';
    hijo.stdout.on('data', d => { salida += d; });
    hijo.stderr.on('data', d => { salida += d; });
    hijo.on('close', codigo => ok({ robot, codigo, segundos: (Date.now() - inicio) / 1000,
      salida, linea: salida.split('\n').find(l => /OK —|ERROR|INCOMPLETO/.test(l)) ?? salida.trim().split('\n').pop() }));
  });
}

let fallas = 0;
const VUELTAS = [
  { ajuste: 1, nombre: 'carga' },
  { ajuste: 2, nombre: 'todos los precios cambiaron' },
  { ajuste: 2, nombre: 'sin cambios', sinEscrituras: true },
  // Goicoechea y Fal devuelven solo el 30 %: se guarda lo leído pero no se da de baja el resto del catálogo
  { ajuste: 2, nombre: 'lectura cortada', corte: true },
  // La base no contesta el primer conteo de activos: antes quedaba "Lista incompleta" hasta el reintento de horas después
  { ajuste: 3, nombre: 'conteo que falla una vez', env: { PRUEBA_FALLA_CONTEO: '1' } },
  // PR lento con tope de 55 s: deja de leer a los 15 s (40 s antes del tope), guarda lo leído y queda fallido para el reintento
  { ajuste: 4, nombre: 'PR cortado por tiempo', robots: ['pr'], env: { PRUEBA_LENTO: '1', ROBOT_TIEMPO_MAX_S: '55' },
    espera: async r => r.codigo === 1 && /^Lista incompleta: se cortó por tiempo/.test(await ultimoError('prautopartes')) },
  // Goicoechea colgado con tope de 8 s: se corta y queda ok=false con el motivo (antes podía quedar ok=null, sin error)
  { ajuste: 4, nombre: 'Goicoechea colgado', robots: ['goicoechea'], env: { PRUEBA_COLGADO: '1', ROBOT_TIEMPO_MAX_S: '8' },
    espera: async r => r.codigo === 1 && r.segundos < 20 && /se cortó por tiempo/.test(await ultimoError('goicoechea')) },
  // La base tarda 300 ms por lote y el tope es de 4 s: el tope corta la LECTURA, no un guardado en curso (02/12 20:09:
  // todos leían rápido y el tope los cortaba guardando). Deben terminar OK aunque pasen el tope.
  { ajuste: 5, nombre: 'guardado lento con tope corto', robots: ['dm', 'distrisuper', 'delviso'],
    env: { PRUEBA_GUARDADO_LENTO: '300', ROBOT_TIEMPO_MAX_S: '4' },
    espera: async r => r.codigo === 0 && r.segundos > 4 && (await ultimoError(r.robot)) === '' },
];
// "sin cambios": los 10 robots guardando a la vez no deben escribir casi nada en la base. Antes de gestion-v21b.sql cada
// corrida bloqueaba (y reescribía) todas las filas: ~150 MB de WAL acá, y en producción gastaba el cupo de disco del plan
// gratis (corrida del 02/12 20:09: consultas de 10 a 100 s). Con --sin-v21b esta comprobación falla.
// (Algo se escribe igual: la primera lectura de las filas recién cambiadas marca sus "hint bits" tras el checkpoint.
// Medido: ~8 MB con v21b contra ~70 MB sin v21b; en una segunda corrida sin cambios, 0 MB.)
const WAL_MAX_SIN_CAMBIOS = 20e6;
// Error de la última corrida registrada ('' si quedó ok=true; 'ABIERTA' si quedó ok=null, que nunca debe pasar)
async function ultimoError(slug) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/scraper_runs?select=ok,error&distribuidor=eq.${slug}&order=inicio.desc&limit=1`,
    { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` } }).then(x => x.json());
  return r[0]?.ok == null ? 'ABIERTA' : r[0].ok ? '' : r[0].error;
}
for (const v of VUELTAS) {
  if (v.sinEscrituras) await sql('checkpoint');   // como en producción: la 1ª escritura de cada página después va entera al WAL
  const wal = await walActual();
  const inicio = Date.now();
  const resultados = await Promise.all((v.robots ?? ROBOTS).map(r => correr(r, v)));
  const escrito = await walDesde(wal);
  console.log(`\nVuelta "${v.nombre}" — ${((Date.now() - inicio) / 1000).toFixed(1)} s en total, ${(escrito / 1e6).toFixed(1)} MB escritos (WAL)`);
  if (v.sinEscrituras && !sinSqlNuevo && escrito > WAL_MAX_SIN_CAMBIOS) {
    console.log(`  ❌ sin cambios en los sitios la base escribió ${(escrito / 1e6).toFixed(1)} MB (máximo ${WAL_MAX_SIN_CAMBIOS / 1e6} MB): ¿falta gestion-v21b.sql?`);
    fallas++;
  }
  for (const r of resultados) {
    // Sin cambios en el sitio no se reescribe nada (salvo sin docs/robots-sincronizar.sql, que reescribe todo)
    const modoViejo = /guardo con upsert_precios/.test(r.salida);
    const cortado = v.corte && ['goicoechea', 'fal'].includes(r.robot);
    // Lectura cortada: se guarda lo leído, no se da de baja nada y la corrida queda fallida ("Lista incompleta") para el reintento
    const ok = v.espera ? await v.espera(r)
      : cortado ? r.codigo === 1 && /no doy de baja ninguno/.test(r.salida) && /^Lista incompleta: leí/.test(await ultimoError(r.robot))
      : r.codigo === 0 && (!v.sinEscrituras || modoViejo || /\(0 nuevos o con cambios\)/.test(r.linea))
        && (await ultimoError(SLUG[r.robot] ?? r.robot)) === '';
    console.log(`  ${ok ? '✅' : '❌'} ${r.robot.padEnd(12)} ${r.segundos.toFixed(1).padStart(5)} s  ${r.linea}${modoViejo ? '  [sin SQL nuevo]' : ''}`);
    if (!ok) fallas++;
  }
}

await sql(`alter role service_role set statement_timeout = '5min'`, SQL_NUEVO, SQL_V21B);   // la base local queda completa
console.log(fallas ? `\n❌ ${fallas} corridas fallaron` : '\n✅ Todos los robots guardaron todo');
process.exit(fallas ? 1 : 0);
