-- =============================================================================
-- Habbo Inventario — El resumen para el widget del iPhone (v2.3.0)
-- Requiere 20261021000000_auditoria_con_mercadillo (y las anteriores).
-- Cómo aplicarlo: Supabase → SQL Editor → pega este archivo completo → Run.
-- Es una sola transacción del editor y se puede ejecutar más de una vez.
--
-- Un widget no puede iniciar sesion como la app. Desde aqui puede leer el Resumen con un
-- token propio, que SOLO sirve para eso:
--
--   1. tokens_widget: los tokens del widget, aparte de tokens_sniper a proposito. Asi el de un
--      Sniper no lee el resumen y el del widget no registra eventos ni fotos. Se guarda solo la
--      huella (SHA-256), se puede revocar y cada usuario ve solo los suyos.
--   2. resumen_widget(p_token, p_zona): la unica funcion que puede llamar el widget (con la
--      clave publica). Devuelve un JSON con las cifras del Resumen de la app. Lo unico que
--      escribe es la hora de ultimo uso del token.
--
-- SIN SESION, auth.uid() ES NULO. Por eso no usa v_compras, v_tasa ni listar_kekos: dentro de
-- una funcion security definer muestran los lotes de TODOS los usuarios (v_compras
-- no trae el propietario) y la tasa sale siempre en 50. Aqui todo se lee de las tablas y se
-- filtra por el dueño del token.
--
-- LAS CIFRAS SON LAS DE LA APP: las reglas son las de v_compras (costo, comision y ganancia de
-- cada lote) y las de public/js/core/tablero.js, historial.js y caducidad.js (periodos,
-- variacion, lo que caduca). npm run verificar las compara con los mismos datos y la misma hora:
-- si cambia una regla alli, hay que cambiarla aqui.
--
-- No cambia ninguna tabla ni funcion anterior, ni toca tus lotes.
-- =============================================================================

-- ─── 0. Comprobación: 20261021000000 ya está aplicada ───────────────────────

do $$
begin
  if to_regprocedure('public.auditoria_con_mercadillo(text)') is null then
    raise exception 'Falta ejecutar antes 20261021000000_auditoria_con_mercadillo.sql (y las anteriores, en orden).';
  end if;
end;
$$;

-- ─── 1. Los tokens del widget ───────────────────────────────────────────────

create table if not exists public.tokens_widget (
  id          bigint generated always as identity primary key,
  propietario uuid not null default auth.uid() references auth.users (id) on delete cascade,
  nombre      text not null check (length(trim(nombre)) > 0),
  hash        text not null unique,
  prefijo     text not null,
  creado_en   timestamptz not null default now(),
  ultimo_uso  timestamptz,
  revocado    boolean not null default false
);
create index if not exists tokens_widget_propietario on public.tokens_widget (propietario);

alter table public.tokens_widget enable row level security;
drop policy if exists "tokens del widget propios" on public.tokens_widget;
create policy "tokens del widget propios" on public.tokens_widget for all to authenticated
  using (propietario = auth.uid()) with check (propietario = auth.uid());

-- La app crea, revoca y borra los suyos; la huella se guarda pero no se vuelve a leer.
revoke all on public.tokens_widget from public, anon, authenticated;
grant select (id, nombre, prefijo, creado_en, ultimo_uso, revocado) on public.tokens_widget to authenticated;
grant insert (nombre, hash, prefijo) on public.tokens_widget to authenticated;
grant update (nombre, revocado) on public.tokens_widget to authenticated;
grant delete on public.tokens_widget to authenticated;

-- Valida el token y devuelve su fila (o lanza PT401). Uso interno.
create or replace function public._token_widget_valido(p_token text)
returns public.tokens_widget
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  t public.tokens_widget%rowtype;
begin
  select * into t from public.tokens_widget
   where hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and not revocado;
  if not found then
    raise exception using errcode = 'PT401', message = 'El token del widget no es válido o fue revocado.';
  end if;
  return t;
end;
$$;

-- ─── 2. Piezas pequeñas (uso interno) ───────────────────────────────────────

-- ¿Es el nombre de una zona horaria (America/Bogota, UTC)? Postgres tambien acepta «UTC-5» o
-- «America/Loquesea5», pero los lee como desfases AL REVES: aqui no valen. Un nombre sin cifras
-- ni signos o existe o da error; con ellos (Etc/GMT+5, America/Port-au-Prince) se busca en la lista.
create or replace function public._zona_horaria_valida(p_zona text)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_zona is null or length(p_zona) > 64 or p_zona !~ '^([A-Za-z_]+(/[A-Za-z0-9_+-]+)+|UTC|GMT)$' then
    return false;
  end if;
  if p_zona ~ '[0-9+-]' then
    return exists (select 1 from pg_catalog.pg_timezone_names z where lower(z.name) = lower(p_zona));
  end if;
  perform now() at time zone p_zona;
  return true;
exception
  when invalid_parameter_value or feature_not_supported then return false;
end;
$$;

-- Una cifra del JSON: hasta 6 decimales y sin ceros de sobra (2.5, no 2.500000).
create or replace function public._cifra_widget(p numeric)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select trim_scale(round(p, 6));
$$;

-- Un instante del JSON: UTC, sin fracciones, terminado en Z.
create or replace function public._hora_widget(p timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
$$;

-- La variacion de la ganancia contra el periodo anterior: variacion() de core/tablero.js. null si
-- no hay con que comparar (o los dos son cero). floor(x + 0.5) = Math.round de JavaScript.
create or replace function public._variacion_widget(p_actual numeric, p_anterior numeric)
returns json
language sql
immutable
set search_path = ''
as $$
  select case
    when p_actual is null or p_anterior is null then null
    when floor(p_actual + 0.5) = 0 and floor(p_anterior + 0.5) = 0 then null
    when floor(p_anterior + 0.5) = 0
      then json_build_object('tipo', case when p_actual > 0 then 'nuevo' else 'baja' end, 'valor', null)
    else json_build_object(
      'tipo', case when abs((p_actual - p_anterior) / abs(p_anterior)) < 0.0005 then 'igual'
                   when p_actual > p_anterior then 'sube' else 'baja' end,
      'valor', public._cifra_widget((p_actual - p_anterior) / abs(p_anterior)))
  end;
$$;

-- ─── 3. El resumen de un usuario a una hora (uso interno) ───────────────────
-- p_ahora va aparte para que las pruebas comparen con la app en el mismo instante.
-- Es json y no jsonb: conserva el orden de los campos del contrato.

create or replace function public._resumen_widget(p_propietario uuid, p_zona text, p_ahora timestamptz)
returns json
language plpgsql
stable
set search_path = ''
as $$
declare
  -- La tasa de v_tasa, pero la del dueño del token.
  v_tasa numeric := coalesce((
    select case when c.valor ~ '^[0-9]+(\.[0-9]+)?$' and c.valor::numeric > 0 then c.valor::numeric end
      from public.config c
     where c.clave = 'tasa_lingo' and c.propietario = p_propietario), 50);
  v_hoy date := (p_ahora at time zone p_zona)::date;
  v_mes date := v_hoy - (extract(day from v_hoy)::integer - 1);
  v_mes_antes date := (v_mes - interval '1 month')::date;
  v_dura interval := public.caducidad_mercadillo();
  v_r json;
begin
  with
  -- Cada lote con las cuentas de v_compras: costo y ganancia (neta de la comision) en creditos.
  precios as (
    select c.id, c.estado, c.pendiente, c.cantidad, f.nombre,
           -- Un keko es una cuenta de Habbo: se compara sin distinguir mayusculas ('' = sin keko).
           lower(trim(coalesce(c.keko, ''))) as keko, trim(c.keko) as keko_nombre,
           c.publicado_en, c.publicado_por, c.vendido_en, c.fecha_venta,
           case when c.moneda_compra = 'lingos' then c.precio_compra * v_tasa else c.precio_compra end as compra,
           case c.estado
             when 'vendido'   then case when c.moneda_venta = 'lingos' then c.precio_venta * v_tasa else c.precio_venta end
             when 'publicado' then case when c.moneda_lista = 'lingos' then c.precio_lista * v_tasa else c.precio_lista end
           end as precio,
           c.estado = 'publicado' and c.moneda_lista = 'creditos' as con_comision
      from public.compras c
      join public.furnis f on f.id = c.furni_id
     where c.propietario = p_propietario
  ),
  lotes as materialized (
    select p.*,
           p.compra * p.cantidad as costo,
           coalesce((p.precio - case when p.con_comision then public.comision_mercadillo(p.precio) else 0 end - p.compra) * p.cantidad, 0) as ganancia
      from precios p
  ),
  -- Lo vendido, con su dia: el de su hora en la zona pedida; sin hora, el que se anoto. Lo
  -- importado del Excel no tiene dia y no entra en ningun periodo.
  ventas as materialized (
    select l.*, coalesce((l.vendido_en at time zone p_zona)::date, l.fecha_venta) as dia
      from lotes l where l.estado = 'vendido'
  ),
  por_estado as (
    select coalesce(sum(costo) filter (where estado = 'comprado' and pendiente), 0)            as revisar_costo,
           coalesce(sum(cantidad) filter (where estado = 'comprado' and pendiente), 0)         as revisar_unidades,
           count(*) filter (where estado = 'comprado' and pendiente)                           as revisar_lotes,
           coalesce(sum(costo) filter (where estado = 'comprado' and not pendiente), 0)        as mano_costo,
           coalesce(sum(cantidad) filter (where estado = 'comprado' and not pendiente), 0)     as mano_unidades,
           count(*) filter (where estado = 'comprado' and not pendiente)                       as mano_lotes,
           coalesce(sum(costo) filter (where estado = 'publicado'), 0)                         as pub_costo,
           coalesce(sum(cantidad) filter (where estado = 'publicado'), 0)                      as pub_unidades,
           count(*) filter (where estado = 'publicado')                                        as pub_lotes,
           coalesce(sum(ganancia) filter (where estado = 'publicado'), 0)                      as pub_ganancia
      from lotes
  ),
  -- Los periodos del Resumen y con que se compara cada uno. «Este mes», con los mismos dias del
  -- mes anterior (sin pasarse del ultimo). Hoy y ayer van sin variacion.
  periodos (orden, clave, desde, hasta, antes_desde, antes_hasta) as (
    values (1, 'hoy',  v_hoy,      v_hoy,     null::date,  null::date),
           (2, 'ayer', v_hoy - 1,  v_hoy - 1, null,        null),
           (3, 'd7',   v_hoy - 6,  v_hoy,     v_hoy - 13,  v_hoy - 7),
           (4, 'd30',  v_hoy - 29, v_hoy,     v_hoy - 59,  v_hoy - 30),
           (5, 'mes',  v_mes,      v_hoy,     v_mes_antes, least(v_mes_antes + (v_hoy - v_mes), v_mes - 1))
  ),
  realizado as (
    select p.orden, p.clave,
           coalesce(sum(v.ganancia) filter (where v.dia between p.desde and p.hasta), 0) as ganancia,
           coalesce(sum(v.costo) filter (where v.dia between p.desde and p.hasta), 0)    as costo,
           count(v.id) filter (where v.dia between p.desde and p.hasta)                  as ventas,
           coalesce(sum(v.cantidad) filter (where v.dia between p.desde and p.hasta), 0) as unidades,
           case when p.antes_desde is not null then
             coalesce(sum(v.ganancia) filter (where v.dia between p.antes_desde and p.antes_hasta), 0) end as antes
      from periodos p left join ventas v on true
     group by p.orden, p.clave, p.antes_desde
  ),
  dias as (
    select d.dia, coalesce(sum(v.ganancia), 0) as ganancia
      from (select v_hoy - n as dia from generate_series(0, 29) n) d
      left join ventas v on v.dia = d.dia
     group by d.dia
  ),
  -- Los kekos de los Snipers, como listar_kekos: los que aprendio un token (aunque este revocado) o
  -- de los que llego un inventario. Cualquier otro es manual.
  kekos_sniper as (
    select t.keko as nombre from public.tokens_sniper t where t.propietario = p_propietario and t.keko is not null
    union
    select i.keko from public.inventario_habbo i where i.propietario = p_propietario
  ),
  -- Los kekos del widget, cada cuenta una sola vez: los de listar_kekos (aunque esten en cero), el
  -- elemento «sin keko» si hay algo sin asignar y, para que las sumas den lo mismo que los totales,
  -- un keko que ya no esta en la lista (un manual que se borro) mientras tenga unidades o ventas de
  -- los ultimos 30 dias. La app tambien lo trata como manual.
  kekos as (
    select distinct on (x.clave) x.clave, x.nombre, x.origen
      from (
        select lower(trim(d.nombre)) as clave, d.nombre, 'sniper' as origen, 1 as orden from kekos_sniper d
        union all
        select lower(trim(m.nombre)), m.nombre, 'manual', 2 from public.kekos m where m.propietario = p_propietario
        union all
        select l.keko, l.keko_nombre, 'manual', 3 from lotes l
         where l.keko <> '' and (l.estado = 'publicado' or (l.estado = 'comprado' and not l.pendiente))
        union all
        select v.keko, v.keko_nombre, 'manual', 3 from ventas v
         where v.keko <> '' and v.dia between v_hoy - 29 and v_hoy
        union all
        select '', null, 'sin', 4 from lotes l where l.keko = ''
      ) x
     order by x.clave, x.orden, x.nombre
  ),
  tenencia_keko as (
    select keko,
           coalesce(sum(cantidad) filter (where estado = 'comprado' and not pendiente), 0) as mano_unidades,
           coalesce(sum(costo) filter (where estado = 'comprado' and not pendiente), 0)    as mano_costo,
           coalesce(sum(cantidad) filter (where estado = 'publicado'), 0)                  as pub_unidades,
           coalesce(sum(costo) filter (where estado = 'publicado'), 0)                     as pub_costo
      from lotes group by keko
  ),
  ventas_keko as (
    select keko,
           coalesce(sum(ganancia) filter (where dia = v_hoy), 0) as hoy_ganancia,
           count(*) filter (where dia = v_hoy)                   as hoy_ventas,
           sum(ganancia)                                         as d30_ganancia,
           count(*)                                              as d30_ventas
      from ventas where dia between v_hoy - 29 and v_hoy group by keko
  ),
  -- Las ofertas que sigue la app: las del Sniper, y nunca las de un keko manual. Lo sin keko si cuenta.
  ofertas as (
    select l.cantidad, l.publicado_en + v_dura as vence
      from lotes l
     where l.estado = 'publicado' and l.publicado_por is distinct from 'manual'
       and (l.keko = '' or l.keko in (select lower(trim(d.nombre)) from kekos_sniper d))
  ),
  caducidad as (
    select count(*) filter (where vence > p_ahora and vence < p_ahora + interval '24 hours')                   as hoy_ofertas,
           coalesce(sum(cantidad) filter (where vence > p_ahora and vence < p_ahora + interval '24 hours'), 0) as hoy_unidades,
           min(vence) filter (where vence > p_ahora and vence < p_ahora + interval '24 hours')                 as proxima,
           coalesce(sum(cantidad) filter (where vence is null or vence <= p_ahora), 0)                         as caducadas
      from ofertas
  )
  select json_build_object(
    'v', 1,
    'calculado_en', public._hora_widget(p_ahora),
    'zona', p_zona,
    'tasa', public._cifra_widget(v_tasa),
    'capital', json_build_object(
      'total', public._cifra_widget(e.revisar_costo + e.mano_costo + e.pub_costo),
      'revisar', json_build_object('costo', public._cifra_widget(e.revisar_costo), 'unidades', e.revisar_unidades, 'lotes', e.revisar_lotes),
      'mano', json_build_object('costo', public._cifra_widget(e.mano_costo), 'unidades', e.mano_unidades, 'lotes', e.mano_lotes),
      'publicado', json_build_object('costo', public._cifra_widget(e.pub_costo), 'unidades', e.pub_unidades, 'lotes', e.pub_lotes)),
    'por_cobrar', json_build_object(
      'ganancia', public._cifra_widget(e.pub_ganancia),
      'entraria', public._cifra_widget(e.pub_costo + e.pub_ganancia),
      'margen', public._cifra_widget(e.pub_ganancia / nullif(e.pub_costo, 0)),
      'lotes', e.pub_lotes),
    'realizado', (select json_object_agg(r.clave, json_build_object(
        'ganancia', public._cifra_widget(r.ganancia),
        'margen', public._cifra_widget(r.ganancia / nullif(r.costo, 0)),
        'ventas', r.ventas,
        'unidades', r.unidades,
        'variacion', public._variacion_widget(r.ganancia, r.antes)) order by r.orden) from realizado r),
    'por_dia', (select json_agg(json_build_object('dia', d.dia, 'ganancia', public._cifra_widget(d.ganancia)) order by d.dia) from dias d),
    'caducan_hoy', json_build_object('ofertas', k.hoy_ofertas, 'unidades', k.hoy_unidades, 'proxima_en', public._hora_widget(k.proxima)),
    'caducadas', json_build_object('unidades', k.caducadas),
    'por_asignar', (select count(*) from public.ventas_por_asignar a where a.propietario = p_propietario and a.estado = 'pendiente'),
    -- La mas reciente del Historial: por dia y, dentro del dia, lo que tiene hora primero. Lo que
    -- no tiene dia (Excel) no se puede ordenar y no cuenta.
    'ultima_venta', (select json_build_object('furni', v.nombre, 'ganancia', public._cifra_widget(v.ganancia), 'unidades', v.cantidad,
          'dia', v.dia, 'en', public._hora_widget(v.vendido_en))
        from ventas v where v.dia is not null
       order by v.dia desc, (v.vendido_en is not null) desc, v.vendido_en desc, v.id desc limit 1),
    'snipers', coalesce((select json_agg(json_build_object('nombre', t.nombre, 'ultimo_contacto', public._hora_widget(t.ultimo_uso)) order by t.id)
        from public.tokens_sniper t where t.propietario = p_propietario and not t.revocado), '[]'::json),
    -- En el orden de listar_kekos: los de los Snipers, los manuales y, al final, lo sin keko.
    'kekos', coalesce((select json_agg(json_build_object(
          'nombre', c.nombre,
          'origen', c.origen,
          'ultimo_contacto', public._hora_widget((select max(t.ultimo_uso) from public.tokens_sniper t
             where t.propietario = p_propietario and not t.revocado and lower(trim(t.keko)) = c.clave)),
          'en_mano', json_build_object('unidades', coalesce(n.mano_unidades, 0), 'costo', public._cifra_widget(coalesce(n.mano_costo, 0))),
          'publicado', json_build_object('unidades', coalesce(n.pub_unidades, 0), 'costo', public._cifra_widget(coalesce(n.pub_costo, 0))),
          'hoy', json_build_object('ganancia', public._cifra_widget(coalesce(w.hoy_ganancia, 0)), 'ventas', coalesce(w.hoy_ventas, 0)),
          'd30', json_build_object('ganancia', public._cifra_widget(coalesce(w.d30_ganancia, 0)), 'ventas', coalesce(w.d30_ventas, 0)))
          order by array_position(array['sniper', 'manual', 'sin'], c.origen), c.clave)
        from kekos c left join tenencia_keko n on n.keko = c.clave left join ventas_keko w on w.keko = c.clave), '[]'::json))
    into v_r
    from por_estado e cross join caducidad k;
  return v_r;
end;
$$;

-- ─── 4. Lo que llama el widget ──────────────────────────────────────────────
-- Con valores por defecto para que, si falta un dato, responda 401 o 400 y no «no existe».

create or replace function public.resumen_widget(p_token text default null, p_zona text default null)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tokens_widget%rowtype;
begin
  t := public._token_widget_valido(p_token);
  if not public._zona_horaria_valida(p_zona) then
    raise exception using errcode = 'PT400', message = 'La zona horaria no es válida: usa un nombre como America/Bogota.';
  end if;
  update public.tokens_widget set ultimo_uso = now() where id = t.id;
  return public._resumen_widget(t.propietario, p_zona, now());
end;
$$;

-- ─── 5. Permisos ────────────────────────────────────────────────────────────

revoke execute on function public._token_widget_valido(text) from public, anon, authenticated;
revoke execute on function public._zona_horaria_valida(text) from public, anon, authenticated;
revoke execute on function public._cifra_widget(numeric) from public, anon, authenticated;
revoke execute on function public._hora_widget(timestamptz) from public, anon, authenticated;
revoke execute on function public._variacion_widget(numeric, numeric) from public, anon, authenticated;
revoke execute on function public._resumen_widget(uuid, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.resumen_widget(text, text) from public;
grant execute on function public.resumen_widget(text, text) to anon, authenticated;
