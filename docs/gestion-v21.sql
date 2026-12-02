-- gestion-v21.sql — Precios a horario: Supabase dispara el robot de precios (06:05, 12:05 y 18:05) y menos choques al guardar (02/12)
-- Pegar entero en Supabase → SQL Editor → Run. Se puede correr más de una vez. Requiere robots-sincronizar.sql (ya aplicado).
--
-- Por qué: el cron de GitHub arrancaba la corrida de las 06:23 entre 7 y 9 HORAS tarde. Ahora Supabase (pg_cron + pg_net) le
-- pide a GitHub que la arranque (workflow_dispatch: empieza en segundos) y el cron de GitHub queda solo de respaldo.
--
-- ═══ ANTES DE CORRER ESTE ARCHIVO (2 pasos, una sola vez) ═══════════════════════════════════════════════════════════════════
-- Paso 1 — Token de GitHub (solo puede arrancar este workflow; no lee ni cambia código):
--   github.com → foto de perfil → Settings → Developer settings → Personal access tokens → Fine-grained tokens →
--   Generate new token:
--     · Token name: danichap-precios-diarios      · Expiration: 1 año (anotar la fecha: al vencer, repetir estos 2 pasos)
--     · Resource owner: Shadowmoonlab              · Repository access: Only select repositories → DANICHAP
--     · Permissions → Repository permissions → Actions: Read and write   (Metadata: Read-only lo agrega GitHub solo)
--   Generate token → copiarlo (empieza con github_pat_…). No pegarlo en ningún archivo, chat ni commit.
-- Paso 2 — Guardarlo en el Vault de Supabase (queda cifrado; solo esta base lo lee). En SQL Editor, en una pestaña NUEVA:
--     select vault.create_secret('PEGAR_ACÁ_EL_TOKEN', 'github_dispatch_token', 'Dispara Precios diarios en GitHub Actions');
--   Run, y después borrar esa pestaña/consulta (el editor guarda el historial). Para cambiarlo cuando venza:
--     select vault.update_secret((select id from vault.secrets where name = 'github_dispatch_token'), 'TOKEN_NUEVO');
--   (También se puede cargar desde el panel: Integrations → Vault → Add new secret, con el nombre github_dispatch_token.)
--
-- ═══ DESPUÉS: PROBARLO ══════════════════════════════════════════════════════════════════════════════════════════════════════
--   select public.disparar_precios_diarios('reintento');           -- devuelve un número (el pedido); en GitHub → Actions
--                                                                 -- aparece una corrida "Precios diarios" en segundos
--   select status_code, content, created from net._http_response order by created desc limit 5;   -- 204 = GitHub la aceptó
--   select jobname, schedule, active from cron.job where jobname like 'precios-diarios%';          -- los 3 horarios
--   select jobid, status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;
--   Si dice 401: token vencido o mal copiado (repetir paso 2 con update_secret). 404: el token no tiene acceso al repo
--   DANICHAP o le falta "Actions: Read and write" (repetir paso 1). 422: el workflow no tiene el campo "modo" (subir el código).
--
-- Qué hace:
--   1. Activa pg_cron y pg_net (extensiones de Supabase).
--   2. public.disparar_precios_diarios(modo): lee el token del Vault y hace POST a la API de GitHub
--      (…/actions/workflows/precios-diarios.yml/dispatches) con ref main e inputs.modo. Solo la usan los jobs de pg_cron:
--      no se puede llamar desde la web ni desde la API (sin permiso para anon, authenticated ni service_role).
--   3. Tres jobs de pg_cron (pg_cron usa hora UTC; Argentina = UTC-3):
--        precios-diarios-0605  '5 9 * * *'   → modo programada (todos, menos los que cargaron bien hace menos de 3 h)
--        precios-diarios-1205  '5 15 * * *'  → modo reintento (solo los que no cargaron hoy)
--        precios-diarios-1805  '5 21 * * *'  → modo reintento
--   4. Guardado de los robots: sincronizar_precios y desactivar_ausentes esperan hasta 30 s si otra escritura tiene tomadas
--      las filas (antes 8 s, el lock_timeout de la API) — el "canceling statement due to lock timeout" de prautopartes.
--      El robot además reintenta ese error con espera (scrapers/lib/db.mjs).
-- No borra ni cambia datos.

-- ── 1. Extensiones ──────────────────────────────────────────────────────────────────────────────────────────────────────────
-- (En la base local de pruebas no existen: se saltean y el resto del archivo igual se puede probar)
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
  else
    raise notice 'pg_cron no está disponible en esta base: no se programan los horarios';
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  else
    raise notice 'pg_net no está disponible en esta base: el disparo no va a poder hacer el pedido a GitHub';
  end if;
end $$;

-- ── 2. Disparo del workflow ─────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.disparar_precios_diarios(p_modo text)
returns bigint             -- id del pedido en net._http_response (null si falta el token)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  if p_modo is null or p_modo not in ('completa', 'programada', 'reintento') then
    raise exception 'Modo inválido: % (completa, programada o reintento)', p_modo;
  end if;
  select ds.decrypted_secret into v_token
  from vault.decrypted_secrets ds
  where ds.name = 'github_dispatch_token'
  limit 1;
  if v_token is null or btrim(v_token) = '' then
    raise warning 'Falta el secreto github_dispatch_token en el Vault (ver docs/gestion-v21.sql, pasos 1 y 2): no se disparó la corrida %', p_modo;
    return null;
  end if;
  return net.http_post(
    url := 'https://api.github.com/repos/Shadowmoonlab/DANICHAP/actions/workflows/precios-diarios.yml/dispatches',
    body := jsonb_build_object('ref', 'main', 'inputs', jsonb_build_object('modo', p_modo)),
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || btrim(v_token),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'danichap-precios-diarios',
      'Content-Type', 'application/json'
    ),
    timeout_milliseconds := 15000
  );
end;
$$;

revoke all on function public.disparar_precios_diarios(text) from public, anon, authenticated, service_role;

-- ── 3. Horarios (pg_cron, hora UTC) ─────────────────────────────────────────────────────────────────────────────────────────
-- Se borran y se vuelven a crear por nombre: correr el archivo de nuevo no duplica nada.
do $$
declare
  j record;
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron') then
    raise notice 'Sin pg_cron: horarios no programados';
    return;
  end if;
  for j in
    select * from (values
      ('precios-diarios-0605', '5 9 * * *',  'programada'),
      ('precios-diarios-1205', '5 15 * * *', 'reintento'),
      ('precios-diarios-1805', '5 21 * * *', 'reintento')
    ) as t(nombre, horario, modo)
  loop
    perform cron.unschedule(c.jobid) from cron.job c where c.jobname = j.nombre;
    perform cron.schedule(j.nombre, j.horario, format('select public.disparar_precios_diarios(%L)', j.modo));
  end loop;
end $$;

-- ── 4. Guardado de los robots: más espera por filas tomadas ─────────────────────────────────────────────────────────────────
-- La API corta a los 8 s cualquier espera de un bloqueo (lock_timeout del rol authenticator). Dentro de estas dos funciones
-- (y solo ahí) se espera hasta 30 s: el guardado de un robot ya no falla porque otra escritura tardó un poco en soltar.
do $$
begin
  if to_regprocedure('public.sincronizar_precios(jsonb, timestamptz)') is not null then
    alter function public.sincronizar_precios(jsonb, timestamptz) set lock_timeout = '30s';
  end if;
  if to_regprocedure('public.desactivar_ausentes(text, text[])') is not null then
    alter function public.desactivar_ausentes(text, text[]) set lock_timeout = '30s';
  end if;
end $$;

notify pgrst, 'reload schema';
