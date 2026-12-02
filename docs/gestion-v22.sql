-- gestion-v22.sql — Caja del día y presupuestos (02/12)
-- Pegar entero en Supabase → SQL Editor → Run. Se puede correr más de una vez. Requiere gestion-v18.sql.
--
-- 1. caja_del_dia: una compra SIN proveedor sale de la caja del día en que se CARGÓ (created_at), no del día de la
--    factura. Antes, una factura fechada ayer y cargada hoy se restaba de la caja de ayer (ya cerrada) y hoy daba un
--    sobrante falso. Los pagos a proveedores siguen por su fecha (el panel ahora anota el "Pagado al contado" con la
--    fecha de hoy). Todo lo demás, igual que en v18.
-- 2. registrar_venta: un presupuesto ya vendido no se puede vender otra vez (dos pestañas o dos admins tocando
--    Cobrar). La segunda venta da error y no se guarda nada (ni venta ni movimiento de stock). Igual que en v17 en
--    todo lo demás. Anular la venta sigue reabriendo el presupuesto.
-- Mismas firmas que antes: create or replace conserva los permisos.

-- ── 1. Caja del día ─────────────────────────────────────────────────────────
create or replace function public.caja_del_dia(p_fecha date)
returns table (medio text, ventas numeric, cobros numeric, ingresos numeric, gastos numeric, retiros numeric,
               pagos_proveedores numeric, compras numeric)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_ini   timestamptz := p_fecha::timestamp at time zone 'America/Argentina/Buenos_Aires';
  v_fin   timestamptz := (p_fecha + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires';
  v_desde boolean     := p_fecha >= public.libro_corte_compras();
begin
  if not (select public.is_admin()) then raise exception 'Solo el administrador puede ver la caja'; end if;
  return query
  with mov as (
    select medio_pago as medio, total as ventas, 0::numeric as cobros, 0::numeric as ingresos, 0::numeric as gastos, 0::numeric as retiros,
           0::numeric as pagos, 0::numeric as compras
    from public.ventas where not anulada and medio_pago <> 'cuenta_corriente' and created_at >= v_ini and created_at < v_fin
    union all
    select medio, 0, monto, 0, 0, 0, 0, 0 from public.pagos_clientes where not anulado and created_at >= v_ini and created_at < v_fin
    union all
    select medio, 0, 0, case when tipo = 'ingreso' then monto else 0 end, case when tipo = 'gasto' then monto else 0 end,
           case when tipo = 'retiro' then monto else 0 end, 0, 0
    from public.movimientos where not anulado and fecha = p_fecha
    union all
    select pp.medio, 0, 0, 0, 0, 0, pp.monto, 0
    from public.pagos_proveedor pp where v_desde and not pp.anulado and pp.fecha = p_fecha
    union all
    select 'efectivo', 0, 0, 0, 0, 0, 0,
           coalesce(rr.total, (select sum(i.cantidad * i.costo_unit) from public.recepcion_items i where i.recepcion_id = rr.id), 0)
    from public.recepciones rr where v_desde and rr.proveedor is null and rr.created_at >= v_ini and rr.created_at < v_fin
  )
  select m.medio, sum(m.ventas), sum(m.cobros), sum(m.ingresos), sum(m.gastos), sum(m.retiros), sum(m.pagos), sum(m.compras)
  from mov m group by m.medio order by m.medio;
end;
$$;

-- ── 2. Venta desde un presupuesto ──────────────────────────────────────────
create or replace function public.registrar_venta(p_venta jsonb)
returns bigint
language plpgsql
set search_path = ''
as $function$
declare
  v_id      bigint;
  v_item_id bigint;
  it        jsonb;
  v_cant    integer;
  v_costo   numeric;
  v_antes   integer;
  v_pago    text := coalesce(nullif(p_venta->>'medio_pago', ''), 'efectivo');
begin
  if not (select public.is_admin()) then
    raise exception 'Solo el administrador puede registrar ventas';
  end if;
  if jsonb_array_length(coalesce(p_venta->'items', '[]'::jsonb)) = 0 then
    raise exception 'La venta no tiene artículos';
  end if;
  if v_pago = 'cuenta_corriente' and nullif(p_venta->>'cliente_id', '') is null then
    raise exception 'Para vender en cuenta corriente elegí un cliente cargado';
  end if;

  insert into public.ventas (cliente_id, cliente_nombre, medio_pago, notas, impreso)
  values (
    nullif(p_venta->>'cliente_id', '')::bigint,
    nullif(p_venta->>'cliente_nombre', ''),
    v_pago,
    nullif(p_venta->>'notas', ''),
    coalesce((p_venta->>'impreso')::boolean, false)
  )
  returning id into v_id;

  for it in select * from jsonb_array_elements(p_venta->'items') loop
    v_cant := (it->>'cantidad')::integer;
    -- Costo: el que manda el mostrador, o el costo cargado del producto propio
    v_costo := coalesce(
      nullif(it->>'costo_unit', '')::numeric,
      (select pc.costo from public.productos_costos pc where pc.producto_id = nullif(it->>'producto_id', '')::uuid)
    );

    insert into public.venta_items
      (venta_id, producto_id, precio_distribuidor_id, codigo, descripcion, cantidad, precio_unit, costo_unit)
    values (
      v_id,
      nullif(it->>'producto_id', '')::uuid,
      nullif(it->>'precio_distribuidor_id', '')::bigint,
      it->>'codigo',
      it->>'descripcion',
      v_cant,
      (it->>'precio_unit')::numeric,
      v_costo
    )
    returning id into v_item_id;

    if coalesce((it->>'reponer')::boolean, true) then
      insert into public.reposicion_items (venta_item_id, codigo, descripcion, cantidad, precio_distribuidor_id)
      values (v_item_id, it->>'codigo', it->>'descripcion', v_cant, nullif(it->>'precio_distribuidor_id', '')::bigint);
    end if;

    if nullif(it->>'producto_id', '') is not null then
      -- "for update": dos ventas del mismo producto a la vez no leen el mismo stock
      select stock_cantidad into v_antes from public.productos
      where id = (it->>'producto_id')::uuid for update;
      if v_antes is not null then
        update public.productos
        set stock_cantidad = greatest(v_antes - v_cant, 0),
            stock          = case when v_antes - v_cant <= 0 then false else stock end
        where id = (it->>'producto_id')::uuid;
        -- Lo que de verdad salió del stock (no se puede descontar más de lo que había)
        update public.venta_items set stock_descontado = least(v_cant, greatest(v_antes, 0)) where id = v_item_id;
      end if;
    end if;
  end loop;

  update public.ventas v
  set total       = s.total,
      costo_total = s.costo,
      ganancia    = s.ganancia
  from (
    select sum(cantidad * precio_unit) as total,
           sum(cantidad * coalesce(costo_unit, 0)) as costo,
           coalesce(sum(cantidad * (precio_unit - costo_unit)) filter (where costo_unit is not null), 0) as ganancia
    from public.venta_items where venta_id = v_id
  ) s
  where v.id = v_id;

  -- Si venía de un presupuesto, queda marcado como vendido. Solo si seguía abierto (v22): si otra pestaña u otro admin
  -- ya lo cobró, el update espera a esa venta, no encuentra la fila abierta y esta venta entera se deshace
  if nullif(p_venta->>'presupuesto_id', '') is not null then
    update public.presupuestos set estado = 'vendido', venta_id = v_id
    where id = (p_venta->>'presupuesto_id')::bigint and estado = 'abierto';
    if not found then
      raise exception 'Ese presupuesto ya se vendió (o se descartó): la venta no se guardó. Revisalo en Presupuestos.';
    end if;
  end if;

  return v_id;
end;
$function$;

notify pgrst, 'reload schema';
