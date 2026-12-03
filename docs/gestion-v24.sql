-- docs/gestion-v24.sql — Buscador más liviano (se puede correr más de una vez).
-- buscar_precios3 (misma firma, mismo resultado y orden): antes, para TODAS las filas que coincidían (19.000 con
-- "paragolpe") leía la fila del disco, calculaba precio en pesos y ordenaba con la ventana, y recién después cortaba en 250.
-- Ahora toma como máximo 3000 candidatos con el índice trigram y solo sobre esos ordena. Hasta 3000 coincidencias el
-- resultado es idéntico; con más (búsquedas de una sola palabra muy general) el recorte es parejo entre proveedores.
-- Con un código de verdad que ya encontró por código, la parte de palabras usa 500 candidatos.
-- Además se borra idx_precios_desc_trgm (58 MB, 5 usos en total, ninguna función ni consulta lo usa): menos escritura
-- para los robots. El buscador usa la columna "busqueda" (idx_precios_busqueda_trgm) y el código (idx_precios_codigo_trgm).

create or replace function public.buscar_precios3(p_patrones text[], p_primera text default null, p_codigo text default null, p_limite integer default 250,
                                                  p_proveedores text[] default null, p_desde integer default 0)
returns table (id bigint, distribuidor text, codigo text, descripcion text, marca text, rubro text, origen text,
               precio_neto numeric, precio_anterior numeric, precio_cambio_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, extensions, public, pg_temp
as $$
declare
  v_condicion text;
  v_primera text;
  v_codigo text := nullif(regexp_replace(coalesce(p_codigo, ''), '[%_\\]', '', 'g'), '');
  v_prov text := '';
  v_tope integer := 3000;   -- candidatos máximos que se ordenan (las coincidencias que sobran no se leen del disco)
  v_hits integer := 0;
begin
  if not (select public.is_admin()) then
    raise exception 'Solo el administrador ve los precios de los proveedores';
  end if;
  -- Cada palabra llega como patrón ya armado por el panel (gestion/texto.js → patron): sinónimos de los
  -- proveedores, lado (-DI/-TD, D/I), números exactos, palabras cortas enteras. Máximo 6, cortos.
  select string_agg(format('t.busqueda ~ %L', p), ' and ')
  into v_condicion
  from unnest(p_patrones[1:6]) p
  where length(trim(p)) between 1 and 200;
  v_primera := nullif(regexp_replace(lower(coalesce(p_primera, '')), '([.*+?^${}()|\[\]\\])', '\\\1', 'g'), '');
  -- Proveedores elegidos con los botones de abajo del buscador (uno o varios): se busca solo en esos
  if coalesce(array_length(p_proveedores, 1), 0) > 0 then
    v_prov := format(' and t.distribuidor = any(%L::text[])', p_proveedores[1:30]);
  end if;
  -- Sin palabras y con proveedores elegidos: TODO lo de esos proveedores, por nombre, de a páginas
  if v_condicion is null and v_codigo is null then
    if v_prov = '' then return; end if;
    return query execute format(
      'select t.id, t.distribuidor, t.codigo, t.descripcion, t.marca, t.rubro, t.origen, t.precio_neto, t.precio_anterior, t.precio_cambio_at
       from public.precios_distribuidor t
       where t.activo %s
       order by t.descripcion, t.id
       limit $1 offset $2', v_prov)
    using least(greatest(coalesce(p_limite, 60), 1), 200), greatest(coalesce(p_desde, 0), 0);
    return;
  end if;

  if v_codigo is not null and length(v_codigo) >= 3 then
    return query
      select t.id, t.distribuidor, t.codigo, t.descripcion, t.marca, t.rubro, t.origen, t.precio_neto, t.precio_anterior, t.precio_cambio_at
      from public.precios_distribuidor t
      where t.activo and t.codigo ilike v_codigo || '%'
        and (coalesce(array_length(p_proveedores, 1), 0) = 0 or t.distribuidor = any(p_proveedores))
      order by lower(t.codigo) = lower(v_codigo) desc, length(t.codigo), t.codigo
      limit 20;
    get diagnostics v_hits = row_count;
    -- Con un código de verdad (tiene números y letras/separadores, o 5+ dígitos) y coincidencias por código, la búsqueda
    -- por palabras sigue (trae el mismo artículo de otros proveedores) pero con menos candidatos
    if v_hits > 0 and v_codigo ~ '[0-9]' and (v_codigo ~ '[^0-9]' or length(v_codigo) >= 5) then v_tope := 500; end if;
  end if;
  if v_condicion is not null then
    -- 1) con el índice trigram se toman los primeros v_tope candidatos (sin leer del disco el resto de las coincidencias);
    -- 2) recién sobre esos se calcula "empieza", el precio en pesos y la ventana de 5 por proveedor.
    -- La tabla está mezclada entre proveedores (correlación ~0,07), así que el recorte no favorece a ninguno.
    return query execute format(
      'with c as materialized (
         select t.id, t.distribuidor, t.codigo, t.descripcion, t.marca, t.rubro, t.origen, t.precio_neto, t.precio_anterior, t.precio_cambio_at
         from public.precios_distribuidor t
         where t.activo and %s%s
         limit $2
       ), x as (
         select c.*, %s as empieza,
                c.precio_neto * case coalesce(p.moneda, ''ARS'') when ''USD'' then k.usd when ''EUR'' then k.eur else 1 end as pesos
         from c
         left join public.proveedores p on p.slug = c.distribuidor
         cross join (select coalesce(cotizacion_usd, 1400) usd, coalesce(cotizacion_eur, 1600) eur from public.config_negocio where id = 1) k
       )
       select x.id, x.distribuidor, x.codigo, x.descripcion, x.marca, x.rubro, x.origen, x.precio_neto, x.precio_anterior, x.precio_cambio_at
       from x
       order by (row_number() over (partition by x.distribuidor order by x.empieza desc, x.pesos asc nulls last) <= 5) desc,
                x.empieza desc, x.pesos asc nulls last
       limit $1',
      v_condicion, v_prov,
      case when v_primera is null then 'true'
           else format('translate(lower(c.descripcion), %L, %L) ~ %L', 'áéíóúüñ', 'aeiouun', '^' || v_primera) end)
    using least(greatest(coalesce(p_limite, 250), 1), 500), v_tope;
  end if;
end;
$$;



revoke all on function public.buscar_precios3(text[], text, text, integer, text[], integer) from public, anon;
grant execute on function public.buscar_precios3(text[], text, text, integer, text[], integer) to authenticated;

drop index if exists public.idx_precios_desc_trgm;

notify pgrst, 'reload schema';
