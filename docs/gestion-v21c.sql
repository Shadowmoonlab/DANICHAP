-- gestion-v21c.sql — Un precio vacío NO borra el bueno (02/12)
-- Pegar entero en Supabase → SQL Editor → Run. Se puede correr más de una vez. Requiere gestion-v21b.sql.
--
-- Por qué: v21b reescribió sincronizar_precios y perdió el coalesce de los precios. Si un robot trae un artículo con
-- precio de lista pero sin neto (o al revés) —por ejemplo porque el sitio cambió de formato—, el costo bueno quedaba en
-- vacío y "precio anterior" se rompía, con la corrida en OK. Ahora un precio que llega vacío conserva el guardado, y
-- solo cuenta como cambio un precio nuevo que vino con valor. Mismo resultado que v21b en todo lo demás (escribe solo
-- las filas que cambiaron, lock_timeout 30 s, mismos permisos).

create or replace function public.sincronizar_precios(p_rows jsonb, p_visto timestamptz)
returns integer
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
       or (f.precio_lista is not null and t.precio_lista is distinct from f.precio_lista)
       or (f.precio_neto  is not null and t.precio_neto  is distinct from f.precio_neto)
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
      precio_lista     = coalesce(excluded.precio_lista, t.precio_lista),
      precio_anterior  = case when excluded.precio_neto is not null and excluded.precio_neto is distinct from t.precio_neto
                              then t.precio_neto else t.precio_anterior end,
      precio_cambio_at = case when excluded.precio_neto is not null and excluded.precio_neto is distinct from t.precio_neto
                              then p_visto else t.precio_cambio_at end,
      precio_neto      = coalesce(excluded.precio_neto, t.precio_neto),
      imagen_url       = coalesce(excluded.imagen_url, t.imagen_url),
      activo           = true,
      visto_at         = p_visto
    -- Por si otra escritura la cambió entre la lectura y acá: se vuelve a comparar
    where not t.activo
       or t.descripcion  is distinct from excluded.descripcion
       or (excluded.precio_lista is not null and t.precio_lista is distinct from excluded.precio_lista)
       or (excluded.precio_neto  is not null and t.precio_neto  is distinct from excluded.precio_neto)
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
