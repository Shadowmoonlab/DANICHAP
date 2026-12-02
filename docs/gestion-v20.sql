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

alter table public.proveedores add column if not exists factura_precio text not null default 'neto';
alter table public.proveedores drop constraint if exists proveedores_factura_precio_check;
alter table public.proveedores add constraint proveedores_factura_precio_check check (factura_precio in ('neto', 'lista'));

-- DM: el "P. Unitario" de su factura es el precio de lista
update public.proveedores set factura_precio = 'lista' where slug = 'dm' and factura_precio <> 'lista';

notify pgrst, 'reload schema';
