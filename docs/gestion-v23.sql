-- gestion-v23.sql — Cuentas corrientes: libro de cheques, avisos de vencimiento, descuento por pronto pago y
-- resumen del proveedor cargado desde un PDF (02/12, pedido de Daniel)
-- Pegar entero en Supabase → SQL Editor → Run. Se puede correr más de una vez. Requiere gestion-v18.sql y v19.
--
-- 1. pagos_proveedor: datos del cheque (número, banco, si es propio o de un tercero) y en qué quedó
--    (pendiente / cobrado / rechazado). registrar_pago_proveedor los guarda (misma firma: conserva los permisos).
-- 2. marcar_cheque(p_id, p_estado): cobrado, rechazado o de nuevo pendiente. Rechazado anula el pago (vuelve la deuda).
-- 3. proveedores.descuentos: lista de descuentos por pronto pago ("5% pagando a 7 días", "3% contado"...).
-- 4. resumenes_proveedor: el admin puede guardar un resumen leído de un PDF (antes solo los robots).
-- 5. cc_vencimientos(p_hoy, p_dias): compras y notas de débito impagas vencidas o que vencen en los próximos días,
--    con lo que queda de cada una igual que cc_proveedores (la plata a cuenta cancela primero lo más viejo).

-- ── 1. Cheques ──────────────────────────────────────────────────────────────
alter table public.pagos_proveedor add column if not exists cheque_numero text;
alter table public.pagos_proveedor add column if not exists cheque_banco text;
alter table public.pagos_proveedor add column if not exists cheque_emisor text;
alter table public.pagos_proveedor add column if not exists cheque_estado text not null default 'pendiente';
alter table public.pagos_proveedor add column if not exists cheque_estado_fecha date;
alter table public.pagos_proveedor drop constraint if exists pagos_proveedor_cheque_emisor_check;
alter table public.pagos_proveedor add constraint pagos_proveedor_cheque_emisor_check
  check (cheque_emisor is null or cheque_emisor in ('propio', 'tercero'));
alter table public.pagos_proveedor drop constraint if exists pagos_proveedor_cheque_estado_check;
alter table public.pagos_proveedor add constraint pagos_proveedor_cheque_estado_check
  check (cheque_estado in ('pendiente', 'cobrado', 'rechazado'));
create index if not exists idx_pagos_proveedor_cheques on public.pagos_proveedor (cheque_fecha_cobro)
  where medio in ('cheque', 'echeq');

-- Igual que en v18; además guarda número, banco y emisor del cheque.
-- p = { proveedor, fecha, monto, medio, cheque_fecha_cobro, cheque_numero, cheque_banco, cheque_emisor, nota,
--       aplicaciones: [{ recepcion_id, monto }] }
create or replace function public.registrar_pago_proveedor(p jsonb)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id        bigint;
  v_prov      text    := nullif(p->>'proveedor', '');
  v_monto     numeric := round(nullif(p->>'monto', '')::numeric, 2);
  v_medio     text    := coalesce(nullif(p->>'medio', ''), 'efectivo');
  v_cheque    boolean;
  v_emisor    text    := nullif(p->>'cheque_emisor', '');
  v_aplicado  numeric := 0;
  v_pend      numeric;
  ap          record;
begin
  if not (select public.is_admin()) then
    raise exception 'Solo el administrador puede cargar pagos a proveedores';
  end if;
  if v_prov is null or not exists (select 1 from public.proveedores where slug = v_prov) then
    raise exception 'Elegí el proveedor';
  end if;
  if v_monto is null or v_monto <= 0 then
    raise exception 'El monto del pago tiene que ser mayor a cero';
  end if;
  if v_medio not in ('efectivo', 'transferencia', 'cheque', 'echeq') then
    raise exception 'Forma de pago desconocida: %', v_medio;
  end if;
  v_cheque := v_medio in ('cheque', 'echeq');
  if v_cheque and v_emisor is not null and v_emisor not in ('propio', 'tercero') then
    raise exception 'El cheque es propio o de un tercero';
  end if;

  insert into public.pagos_proveedor (proveedor, fecha, monto, medio, cheque_fecha_cobro, cheque_numero, cheque_banco, cheque_emisor, nota)
  values (v_prov,
          coalesce(nullif(p->>'fecha', '')::date, (now() at time zone 'America/Argentina/Buenos_Aires')::date),
          v_monto, v_medio,
          case when v_cheque then nullif(p->>'cheque_fecha_cobro', '')::date end,
          case when v_cheque then left(nullif(trim(p->>'cheque_numero'), ''), 40) end,
          case when v_cheque then left(nullif(trim(p->>'cheque_banco'), ''), 80) end,
          case when v_cheque then v_emisor end,
          nullif(trim(p->>'nota'), ''))
  returning id into v_id;

  for ap in
    select (x->>'recepcion_id')::bigint as rid, round(sum((x->>'monto')::numeric), 2) as monto
    from jsonb_array_elements(coalesce(p->'aplicaciones', '[]'::jsonb)) x
    where nullif(x->>'monto', '')::numeric > 0
    group by 1 having round(sum((x->>'monto')::numeric), 2) > 0 order by 1
  loop
    perform 1 from public.recepciones where id = ap.rid and proveedor = v_prov for update;
    if not found then
      raise exception 'El remito Nº % no es de este proveedor', ap.rid;
    end if;
    v_pend := public.saldo_recepcion(ap.rid);
    if ap.monto > v_pend then
      raise exception 'Al remito Nº % le faltan pagar $ % y se quiso aplicar $ %', ap.rid, round(v_pend, 2), round(ap.monto, 2);
    end if;
    v_aplicado := v_aplicado + ap.monto;
    if v_aplicado > v_monto then
      raise exception 'Lo aplicado a los remitos ($ %) es más que el pago ($ %)', round(v_aplicado, 2), round(v_monto, 2);
    end if;
    insert into public.pagos_aplicaciones (pago_id, recepcion_id, monto) values (v_id, ap.rid, ap.monto);
  end loop;

  return v_id;
end;
$$;

-- ── 2. Marcar un cheque ─────────────────────────────────────────────────────
-- Rechazado: el pago se anula (deja de restar del saldo) junto con su nota de descuento por pronto pago, si la tenía,
-- y no se puede volver atrás; cobrado ↔ pendiente sí.
create or replace function public.marcar_cheque(p_id bigint, p_estado text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.pagos_proveedor%rowtype;
begin
  if not (select public.is_admin()) then
    raise exception 'Solo el administrador puede marcar cheques';
  end if;
  if p_estado is null or p_estado not in ('pendiente', 'cobrado', 'rechazado') then
    raise exception 'Estado de cheque desconocido: %', p_estado;
  end if;
  select * into v from public.pagos_proveedor where id = p_id for update;
  if not found or v.medio not in ('cheque', 'echeq') then
    raise exception 'El pago Nº % no es un cheque', p_id;
  end if;
  if v.cheque_estado = 'rechazado' then
    raise exception 'El cheque del pago Nº % ya figura rechazado', p_id;
  end if;
  if v.anulado then
    raise exception 'El pago Nº % está anulado', p_id;
  end if;
  update public.pagos_proveedor
     set cheque_estado = p_estado,
         cheque_estado_fecha = case when p_estado = 'pendiente' then null
                                    else (now() at time zone 'America/Argentina/Buenos_Aires')::date end,
         anulado = (p_estado = 'rechazado')
   where id = p_id;
  -- Si con ese pago se cargó un descuento por pronto pago (nota de crédito con "· pago Nº <id>" en el motivo), se anula también
  if p_estado = 'rechazado' then
    update public.notas_proveedor
       set anulado = true
     where proveedor = v.proveedor and tipo = 'credito' and not anulado
       and motivo like 'Descuento por pronto pago %· pago Nº ' || p_id;
  end if;
end;
$$;

-- ── 3. Descuentos por pronto pago del proveedor (puede tener varios) ────────
-- descuentos = [{ "nombre": "pagando a 7 días", "pct": 5 }, ...]; cada % mayor a 0 y menor a 100, hasta 20.
create or replace function public.descuentos_validos(d jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(d) <> 'array' then false
              when jsonb_array_length(d) > 20 then false
              else not exists (
                select 1 from jsonb_array_elements(d) x
                where case when jsonb_typeof(x) <> 'object' or coalesce(jsonb_typeof(x->'pct'), '') <> 'number' then true
                           else (x->>'pct')::numeric <= 0 or (x->>'pct')::numeric >= 100
                                or coalesce(jsonb_typeof(x->'nombre'), 'string') <> 'string' or length(coalesce(x->>'nombre', '')) > 80
                      end)
         end;
$$;
alter table public.proveedores add column if not exists descuentos jsonb not null default '[]'::jsonb;
alter table public.proveedores drop constraint if exists proveedores_descuentos_check;
alter table public.proveedores add constraint proveedores_descuentos_check check (public.descuentos_validos(descuentos));

-- ── 4. Resumen del proveedor cargado desde un PDF (lo guarda el admin desde el panel) ──
drop policy if exists resumenes_proveedor_admin_insert on public.resumenes_proveedor;
create policy resumenes_proveedor_admin_insert on public.resumenes_proveedor
  for insert with check ((select public.is_admin()));
grant insert on public.resumenes_proveedor to authenticated;

-- ── 5. Vencimientos ─────────────────────────────────────────────────────────
-- Mismo reparto que cc_proveedores (v18): lo que queda de cada remito y nota de débito suelta después de aplicar la
-- plata a favor que no está aplicada a un remito. Solo proveedores con plazo de pago. vence <= hoy + p_dias.
create or replace function public.cc_vencimientos(p_hoy date default null, p_dias integer default 7)
returns table (proveedor text, nombre text, tipo text, ref_id bigint, nro_comprobante text, fecha date, vence date, queda numeric)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_hoy date := coalesce(p_hoy, (now() at time zone 'America/Argentina/Buenos_Aires')::date);
begin
  if not (select public.is_admin()) then raise exception 'Solo el administrador puede ver las cuentas corrientes'; end if;

  return query
  with
  rec as (
    select r.id, r.proveedor, r.nro_comprobante,
           coalesce(r.fecha, (r.created_at at time zone 'America/Argentina/Buenos_Aires')::date) as fecha,
           coalesce(r.total, (select sum(i.cantidad * i.costo_unit) from public.recepcion_items i where i.recepcion_id = r.id), 0) as total
    from public.recepciones r where r.proveedor is not null
  ),
  apl as (
    select a.recepcion_id, sum(a.monto) as m
    from public.pagos_aplicaciones a join public.pagos_proveedor pp on pp.id = a.pago_id
    where not pp.anulado group by 1
  ),
  nrec as (
    select n.recepcion_id, sum(case when n.tipo = 'debito' then n.monto else -n.monto end) as m
    from public.notas_proveedor n where not n.anulado and n.recepcion_id is not null group by 1
  ),
  docs as (
    select rec.proveedor, rec.fecha, 0 as orden, rec.id as ref, 'compra'::text as tipo, rec.nro_comprobante as nro,
           rec.total + coalesce(nrec.m, 0) - coalesce(apl.m, 0) as pend
    from rec left join apl on apl.recepcion_id = rec.id left join nrec on nrec.recepcion_id = rec.id
    union all
    select n.proveedor, n.fecha, 1, n.id, 'nota_debito', n.motivo, n.monto
    from public.notas_proveedor n where not n.anulado and n.tipo = 'debito' and n.recepcion_id is null
  ),
  pagos_libres as (
    select pp.proveedor, pp.monto - coalesce((select sum(a.monto) from public.pagos_aplicaciones a where a.pago_id = pp.id), 0) as m
    from public.pagos_proveedor pp where not pp.anulado
  ),
  favor as (
    select x.proveedor, sum(x.m) as m from (
      select pl.proveedor, pl.m from pagos_libres pl
      union all
      select n.proveedor, n.monto from public.notas_proveedor n where not n.anulado and n.tipo = 'credito' and n.recepcion_id is null
      union all
      select d.proveedor, -d.pend from docs d where d.pend < 0
    ) x group by 1
  ),
  fifo as (
    select d.*, sum(d.pend) over (partition by d.proveedor order by d.fecha, d.orden, d.ref rows unbounded preceding) - d.pend as antes
    from docs d where d.pend > 0
  ),
  resto as (
    select f.proveedor, f.tipo, f.ref, f.nro, f.fecha, greatest(0, f.pend - greatest(0, coalesce(fv.m, 0) - f.antes)) as queda
    from fifo f left join favor fv on fv.proveedor = f.proveedor
  )
  select rs.proveedor, pr.nombre, rs.tipo, rs.ref, rs.nro, rs.fecha, rs.fecha + pr.plazo_dias, round(rs.queda, 2)
  from resto rs join public.proveedores pr on pr.slug = rs.proveedor
  where pr.plazo_dias is not null and rs.queda >= 0.01 and rs.fecha + pr.plazo_dias <= v_hoy + greatest(coalesce(p_dias, 7), 0)
  order by rs.fecha + pr.plazo_dias, pr.nombre, rs.ref;
end;
$$;

revoke all on function public.marcar_cheque(bigint, text)    from public, anon;
revoke all on function public.cc_vencimientos(date, integer) from public, anon;
grant execute on function public.marcar_cheque(bigint, text)        to authenticated;
grant execute on function public.cc_vencimientos(date, integer)     to authenticated;

notify pgrst, 'reload schema';
