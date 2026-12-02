-- gestion-v21b.sql — Guardado de los robots sin escribir lo que no cambió (02/12, después de la corrida lenta de las 20:09 UTC)
-- Pegar entero en Supabase → SQL Editor → Run. Se puede correr más de una vez. Requiere gestion-v21.sql.
--
-- Qué pasaba: sincronizar_precios hacía INSERT … ON CONFLICT DO UPDATE … WHERE <cambió>. Aunque el WHERE descarta la
-- actualización, Postgres BLOQUEA igual cada fila que choca (lo dice su documentación): marcar el bloqueo escribe en la
-- página de la fila. Resultado: en cada corrida se reescribían todas las páginas de la tabla (~130 MB + el WAL), aunque no
-- cambiara ni un precio. En el plan gratis el disco tiene un cupo de escritura por ráfagas: la corrida de las 19:03 lo
-- gastó y la de las 20:09 encontró el disco lento (consultas de 10 a 100 s, igual que la de las 07:03 de hoy).
-- Ahora la función primero separa, solo leyendo, las filas nuevas o con cambios, y escribe únicamente esas: una corrida
-- sin cambios no escribe nada en la tabla. Lo que queda guardado es exactamente lo mismo que antes.
-- Medido en la base local (npm run test:v21): 20.000 filas sin cambios → antes 17 MB de WAL (más la reescritura de
-- las páginas), con v21b 0 MB. En producción una corrida completa son ~215.000 filas: ~180 MB menos por corrida.

create or replace function public.sincronizar_precios(p_rows jsonb, p_visto timestamptz)
returns integer          -- filas nuevas o con cambios
language sql
security definer
set search_path = ''
set lock_timeout = '30s'
as $$
  with filas as (
    select distinct on (codigo) *
    from jsonb_to_recordset(p_rows) as r(
      distribuidor text, codigo text, descripcion text, marca text, rubro text,
      origen text, precio_lista numeric, precio_neto numeric, imagen_url text
    )
    order by codigo
  ), cambiadas as (
    -- Solo lectura: nuevas, dadas de baja o con algún dato distinto (mismas condiciones que el WHERE de abajo)
    select f.*
    from filas f
    left join public.precios_distribuidor t on t.distribuidor = f.distribuidor and t.codigo = f.codigo
    where t.codigo is null
       or not t.activo
       or t.descripcion  is distinct from f.descripcion
       or t.precio_lista is distinct from f.precio_lista
       or t.precio_neto  is distinct from f.precio_neto
       or (f.marca      is not null and t.marca      is distinct from f.marca)
       or (f.rubro      is not null and t.rubro      is distinct from f.rubro)
       or (f.origen     is not null and t.origen     is distinct from f.origen)
       or (f.imagen_url is not null and t.imagen_url is distinct from f.imagen_url)
  ), ins as (
    insert into public.precios_distribuidor as t
      (distribuidor, codigo, descripcion, marca, rubro, origen,
       precio_lista, precio_neto, imagen_url, activo, visto_at)
    select distribuidor, codigo, descripcion, marca, rubro, origen,
           precio_lista, precio_neto, imagen_url, true, p_visto
    from cambiadas
    on conflict (distribuidor, codigo) do update set
      descripcion      = excluded.descripcion,
      marca            = coalesce(excluded.marca, t.marca),
      rubro            = coalesce(excluded.rubro, t.rubro),
      origen           = coalesce(excluded.origen, t.origen),
      precio_lista     = excluded.precio_lista,
      precio_anterior  = case when excluded.precio_neto is distinct from t.precio_neto
                              then t.precio_neto else t.precio_anterior end,
      precio_cambio_at = case when excluded.precio_neto is distinct from t.precio_neto
                              then p_visto else t.precio_cambio_at end,
      precio_neto      = excluded.precio_neto,
      imagen_url       = coalesce(excluded.imagen_url, t.imagen_url),
      activo           = true,
      visto_at         = p_visto
    -- Por si otra escritura la cambió entre la lectura y acá: se vuelve a comparar
    where not t.activo
       or t.descripcion  is distinct from excluded.descripcion
       or t.precio_lista is distinct from excluded.precio_lista
       or t.precio_neto  is distinct from excluded.precio_neto
       or (excluded.marca      is not null and t.marca      is distinct from excluded.marca)
       or (excluded.rubro      is not null and t.rubro      is distinct from excluded.rubro)
       or (excluded.origen     is not null and t.origen     is distinct from excluded.origen)
       or (excluded.imagen_url is not null and t.imagen_url is distinct from excluded.imagen_url)
    returning 1
  )
  select count(*)::integer from ins;
$$;

revoke all on function public.sincronizar_precios(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.sincronizar_precios(jsonb, timestamptz) to service_role;

notify pgrst, 'reload schema';
