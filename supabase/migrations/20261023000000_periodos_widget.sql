-- =============================================================================
-- Habbo Inventario — Los períodos del widget del iPhone (widget 1.2.0)
-- Requiere 20261022000000_resumen_widget (y las anteriores).
-- Cómo aplicarlo: Supabase → SQL Editor → pega este archivo completo → Run.
-- Es una sola transacción del editor y se puede ejecutar más de una vez.
--
-- OPCIONAL, como la anterior: solo la necesita quien use el widget. El 1.2.0 trae botones (Hoy,
-- 7 días, 30 días y Todo) y para eso resumen_widget entrega tres datos mas. Sigue en «v: 1» y
-- todo lo que ya mandaba sale igual:
--
--   1. realizado.todo: lo mismo que los demas periodos, con todo el historico y sin variacion.
--   2. historia: [{ dia, ganancia }] desde la primera venta hasta hoy, en tramos iguales (60 como
--      mucho; el ultimo puede quedar mas corto). «dia» es el primer dia del tramo. La suma da
--      exactamente realizado.todo.ganancia. Sin ventas, una lista vacia.
--   3. En cada keko, d7 y todo, con los mismos campos que hoy y d30.
--
-- LAS VENTAS SIN FECHA (las importadas del Excel) cuentan en «todo», como en el Resumen de la app,
-- y en historia van en el primer tramo.
--
-- Rehace _resumen_widget, la funcion interna de la 20261022000000. Si algun dia vuelves a ejecutar
-- aquella, ejecuta tambien esta. No cambia ninguna tabla ni toca tus lotes ni tus tokens.
-- =============================================================================

-- ─── 0. Comprobación: 20261022000000 ya está aplicada ───────────────────────

do $$
begin
  if to_regprocedure('public._resumen_widget(uuid,text,timestamptz)') is null then
    raise exception 'Falta ejecutar antes 20261022000000_resumen_widget.sql (y las anteriores, en orden).';
  end if;
end;
$$;

-- ─── 1. Cuántos días dura cada tramo de la historia (uso interno) ───────────
-- Los menos posibles para que, contando los dos extremos, no salgan mas de 60 tramos.

create or replace function public._dias_por_tramo_widget(p_desde date, p_hasta date)
returns integer
language sql
immutable
set search_path = ''
as $$
  select greatest(1, ceil((p_hasta - p_desde + 1) / 60.0))::integer;
$$;

-- ─── 2. El resumen de un usuario a una hora (uso interno) ───────────────────
-- La de 20261022000000 con lo nuevo: el periodo «todo», la historia y dos periodos mas por keko.
-- p_ahora va aparte para que las pruebas comparen con la app en el mismo instante.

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
  -- mes anterior (sin pasarse del ultimo). Hoy y ayer van sin variacion. «Todo» no tiene fechas:
  -- cuenta cada venta, tambien las que no tienen dia, como en la app.
  periodos (orden, clave, desde, hasta, antes_desde, antes_hasta) as (
    values (1, 'hoy',  v_hoy,      v_hoy,     null::date,  null::date),
           (2, 'ayer', v_hoy - 1,  v_hoy - 1, null,        null),
           (3, 'd7',   v_hoy - 6,  v_hoy,     v_hoy - 13,  v_hoy - 7),
           (4, 'd30',  v_hoy - 29, v_hoy,     v_hoy - 59,  v_hoy - 30),
           (5, 'mes',  v_mes,      v_hoy,     v_mes_antes, least(v_mes_antes + (v_hoy - v_mes), v_mes - 1)),
           (6, 'todo', null,       null,      null,        null)
  ),
  realizado as (
    select p.orden, p.clave,
           coalesce(sum(v.ganancia) filter (where p.desde is null or v.dia between p.desde and p.hasta), 0) as ganancia,
           coalesce(sum(v.costo) filter (where p.desde is null or v.dia between p.desde and p.hasta), 0)    as costo,
           count(v.id) filter (where p.desde is null or v.dia between p.desde and p.hasta)                  as ventas,
           coalesce(sum(v.cantidad) filter (where p.desde is null or v.dia between p.desde and p.hasta), 0) as unidades,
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
  -- Todo el historico en tramos iguales, desde la primera venta con dia hasta hoy (el ultimo puede
  -- quedar mas corto). Sin ventas no hay tramos. Lo que no tiene dia (Excel) va en el primero: la
  -- curva de la app tambien empieza ahi. Lo que tenga un dia posterior a hoy, en el ultimo.
  tramos as (
    select x.desde, public._dias_por_tramo_widget(x.desde, v_hoy) as largo
      from (select least(min(v.dia), v_hoy) as desde from ventas v having count(*) > 0) x
  ),
  por_tramo as (
    select (least(coalesce(v.dia, t.desde), v_hoy) - t.desde) / t.largo as n, sum(v.ganancia) as ganancia
      from ventas v cross join tramos t
     group by 1
  ),
  -- Cada tramo es la resta de dos acumulados ya redondeados: asi la suma da realizado.todo exacto.
  acumulado as (
    select t.desde + g.n * t.largo as dia,
           public._cifra_widget(sum(coalesce(p.ganancia, 0)) over (order by g.n)) as hasta_aqui
      from tramos t
      cross join lateral generate_series(0, (v_hoy - t.desde) / t.largo) as g(n)
      left join por_tramo p on p.n = g.n
  ),
  historia as (
    select a.dia, a.hasta_aqui - coalesce(lag(a.hasta_aqui) over (order by a.dia), 0) as ganancia
      from acumulado a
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
           coalesce(sum(ganancia) filter (where dia = v_hoy), 0)                        as hoy_ganancia,
           count(*) filter (where dia = v_hoy)                                          as hoy_ventas,
           coalesce(sum(ganancia) filter (where dia between v_hoy - 6 and v_hoy), 0)    as d7_ganancia,
           count(*) filter (where dia between v_hoy - 6 and v_hoy)                      as d7_ventas,
           coalesce(sum(ganancia) filter (where dia between v_hoy - 29 and v_hoy), 0)   as d30_ganancia,
           count(*) filter (where dia between v_hoy - 29 and v_hoy)                     as d30_ventas,
           sum(ganancia)                                                                as todo_ganancia,
           count(*)                                                                     as todo_ventas
      from ventas group by keko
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
    'historia', coalesce((select json_agg(json_build_object('dia', h.dia, 'ganancia', public._cifra_widget(h.ganancia)) order by h.dia) from historia h), '[]'::json),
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
          'd7', json_build_object('ganancia', public._cifra_widget(coalesce(w.d7_ganancia, 0)), 'ventas', coalesce(w.d7_ventas, 0)),
          'd30', json_build_object('ganancia', public._cifra_widget(coalesce(w.d30_ganancia, 0)), 'ventas', coalesce(w.d30_ventas, 0)),
          'todo', json_build_object('ganancia', public._cifra_widget(coalesce(w.todo_ganancia, 0)), 'ventas', coalesce(w.todo_ventas, 0)))
          order by array_position(array['sniper', 'manual', 'sin'], c.origen), c.clave)
        from kekos c left join tenencia_keko n on n.keko = c.clave left join ventas_keko w on w.keko = c.clave), '[]'::json))
    into v_r
    from por_estado e cross join caducidad k;
  return v_r;
end;
$$;

-- ─── 3. Permisos ────────────────────────────────────────────────────────────

revoke execute on function public._dias_por_tramo_widget(date, date) from public, anon, authenticated;
revoke execute on function public._resumen_widget(uuid, text, timestamptz) from public, anon, authenticated;
