-- Crear un token para el widget del iPhone (necesita la migracion 20261022000000_resumen_widget).
--
-- Uso: pegar en el SQL Editor de Supabase y pulsar Run. El token sale UNA sola vez, en la columna
-- «token»: copialo directo al widget (en Scriptable, guardalo en el Keychain, no en el script). En
-- la base queda solo su huella. No lo pegues en ningun chat.
--
-- El token solo sirve para LEER el resumen. Cada vez que corras esto se crea uno nuevo; para
-- anularlos, 2-revocar-tokens.sql. Desde la 2.3.0 tambien se hace en la app, sin este archivo:
-- Ajustes › Widget del iPhone.
--
-- Solo si tu proyecto tiene varios usuarios: escribe el correo del tuyo en la primera linea.

with p as materialized (
  select ''::text       as correo,   -- vacio si solo hay un usuario
         'iPhone'::text as nombre    -- para reconocerlo
),
usuarios as materialized (
  select u.id from auth.users u, p
   where trim(p.correo) = '' or lower(u.email) = lower(trim(p.correo))
),
dueno as materialized (
  select (array_agg(id))[1] as id from usuarios having count(*) = 1
),
nuevo as materialized (
  -- Dos uuid al azar: 244 bits.
  select 'hbw_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as token
),
guardado as (
  insert into public.tokens_widget (propietario, nombre, hash, prefijo)
  select d.id, p.nombre, encode(sha256(convert_to(n.token, 'UTF8')), 'hex'), left(n.token, 12)
    from dueno d, p, nuevo n
  returning id
)
select case when exists (select 1 from guardado) then (select token from nuevo)
            else 'NO SE CREO: hay ' || (select count(*) from usuarios) || ' usuarios con ese correo. Escribe el tuyo en la primera linea.' end as token;
