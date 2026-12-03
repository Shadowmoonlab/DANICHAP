// dev/prueba-v24.mjs — Prueba docs/gestion-v24.sql contra la base LOCAL (npm run dev en otra terminal).
// Corre el SQL dos veces (tiene que poder repetirse) y prueba el buscador como el administrador, dentro de una
// transacción que se deshace al final: no deja nada en la base. Datos ficticios.
// Uso: npm run test:v24
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { PORTS, PG_SUPERUSER, DEV_USERS } from './config.mjs';
import { patron } from '../gestion/texto.js';

const { Client } = createRequire(import.meta.url)('pg');
const db = new Client({ host: '127.0.0.1', port: PORTS.postgres, user: PG_SUPERUSER.user, password: PG_SUPERUSER.password, database: 'postgres' });
try { await db.connect(); } catch { console.error('Primero corré "npm run dev" en otra terminal.'); process.exit(1); }

let fallas = 0;
const revisar = (ok, texto) => { console.log(`${ok ? '✅' : '❌'} ${texto}`); if (!ok) fallas++; };

const SQL = fs.readFileSync(new URL('../docs/gestion-v24.sql', import.meta.url), 'utf8');
for (const vuelta of [1, 2]) {
  try { await db.query(SQL); revisar(true, `gestion-v24.sql corre sin error (vuelta ${vuelta})`); }
  catch (e) { revisar(false, `gestion-v24.sql vuelta ${vuelta}: ${e.message}`); }
}
revisar((await db.query(`select 1 from pg_indexes where indexname = 'idx_precios_desc_trgm'`)).rowCount === 0, 'el índice de la descripción ya no existe');

await db.query('begin');
try {
  // 4000 paragolpes ficticios (más que el tope de candidatos) repartidos en 4 proveedores, y dos códigos parecidos
  await db.query(`insert into public.precios_distribuidor (distribuidor, codigo, descripcion, precio_lista, precio_neto)
    select 'v24p' || (g % 4), 'V24P-' || g, 'PARAGOLPE DEL PRUEBA ' || g, 1000 + g, 1000 + g from generate_series(1, 4000) g`);
  await db.query(`insert into public.precios_distribuidor (distribuidor, codigo, descripcion, precio_lista, precio_neto) values
    ('v24p1', 'ZZ-V24-0001X', 'ZOCALO PRUEBA LARGO', 5, 5), ('v24p2', 'ZZ-V24-0001', 'ZOCALO PRUEBA EXACTO', 9, 9)`);
  await db.query('analyze public.precios_distribuidor');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: DEV_USERS.admin.id, role: 'authenticated' })]);
  await db.query('set local role authenticated');
  const buscar = async (ps, primera, codigo) => (await db.query('select * from public.buscar_precios3($1, $2, $3, 250, null)', [ps, primera, codigo])).rows;

  const parag = await buscar([patron('paragolpe')], 'paragolpe', 'paragolpe');
  revisar(parag.length === 250, `"paragolpe" devuelve 250 de las 4000 coincidencias (${parag.length})`);
  revisar(new Set(parag.slice(0, 20).map(r => r.distribuidor)).size === 4, 'los primeros resultados traen a los 4 proveedores');

  const cod = await buscar([patron('zz'), patron('v24'), patron('0001')], 'zz', 'ZZ-V24-0001');
  revisar(cod[0]?.codigo === 'ZZ-V24-0001', `el código exacto va primero (${cod[0]?.codigo})`);
  revisar(cod.some(r => r.codigo === 'ZZ-V24-0001X'), 'el código que empieza igual también aparece');

  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: DEV_USERS.cliente.id, role: 'authenticated' })]);
  await db.query('set local role authenticated');
  await db.query('savepoint s');
  try { await buscar([patron('paragolpe')], 'paragolpe', null); revisar(false, 'un cliente no tendría que poder buscar'); }
  catch (e) { revisar(/administrador/.test(e.message), 'un cliente no puede buscar en los precios de proveedores'); }
} catch (e) {
  revisar(false, `error inesperado: ${e.message}`);
} finally {
  await db.query('rollback');
}

await db.end();
console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
