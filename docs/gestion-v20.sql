-- gestion-v20.sql — Qué precio figura en la factura de cada proveedor (02/12)
-- Pegar entero en Supabase → SQL Editor → Run. Se puede correr más de una vez. Requiere gestion-v19.sql.
--
-- Qué agrega:
--   proveedores.factura_precio   'neto' (el precio con el descuento de Daniel, como hasta ahora) o 'lista' (el precio de
--                                lista). En Recepción → Cargar a mano, al escribir el código el costo sale de esa columna
--                                de precios_distribuidor. DM factura a precio de lista (el descuento no va en el unitario).
--                                Se cambia desde Proveedores → Editar.
-- No toca ninguna función: el IVA y las percepciones se suman en el panel y se guardan en recepciones.total (como el
-- total leído de la factura), que es lo que ya usan la cuenta corriente y el Libro diario.

-- La columna se crea una sola vez. DM ("P. Unitario" de su factura = precio de lista) queda en 'lista' solo en esa
-- primera corrida: si después Daniel lo cambia desde Proveedores → Editar, volver a correr este archivo no lo pisa.
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'proveedores' and column_name = 'factura_precio') then
    alter table public.proveedores add column factura_precio text not null default 'neto';
    update public.proveedores set factura_precio = 'lista' where slug = 'dm';
  end if;
end $$;
alter table public.proveedores drop constraint if exists proveedores_factura_precio_check;
alter table public.proveedores add constraint proveedores_factura_precio_check check (factura_precio in ('neto', 'lista'));

notify pgrst, 'reload schema';
