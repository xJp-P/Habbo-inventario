-- Observacion de la foto del Mercadillo (v2.2.0, migracion 24). SOLO LECTURA: es una unica
-- consulta que mira y no cambia nada.
--
-- Uso: pegar en el SQL Editor de Supabase y pulsar Run. Sale, por keko, si su foto llega y que
-- cuadra; cuanto se movio (ACTIVIDAD); y debajo cada diferencia que vieron las fotos en los ultimos
-- dias.
--
-- Lo importante es lo que dice «LA CORREGIRIA SOLA»: todavia no lo hace. Comprueba en Habbo si
-- habria acertado; de eso depende encenderlo.
--
-- Las PASAJERAS (duraron menos de 10 minutos y nunca se habrian corregido) no se listan: son lo
-- normal entre una foto y la otra, p. ej. lo que caduca y aun no salio en el inventario. Cuantas
-- hubo se dice en la fila de cada keko; para verlas, pon 0 en «pasajera_min».
--
-- La ACTIVIDAD son las unidades que el Sniper aviso de ese keko: sin diferencias y con muchas
-- publicaciones, los avisos no se pierden; sin publicaciones, todavia no se sabe. Lo registrado a
-- mano en la app no cuenta. La base no guarda cuando llego la primera foto: si tu Sniper empezo a
-- mandarlas otro dia, cambia «desde».

with p as (select 14 as dias, 10 as pasajera_min, 'America/Bogota'::text as zona, timestamptz '2026-12-22 17:50-05' as desde),
kekos as (
  select distinct on (t.propietario, lower(t.keko)) t.propietario, t.keko
    from public.tokens_sniper t where t.keko is not null and not t.revocado order by t.propietario, lower(t.keko), t.id
),
foto as (
  select k.propietario, k.keko, m.leida_en, m.errores, jsonb_array_length(m.ofertas) as ofertas, i.recibido_en as inventario_en,
         public._comparar_mercadillo(k.propietario, k.keko)->'resumen' as r
    from kekos k
    left join public.mercadillo_habbo m on m.propietario = k.propietario and lower(m.keko) = lower(k.keko)
    left join public.inventario_habbo i on i.propietario = k.propietario and lower(i.keko) = lower(k.keko)
),
-- Una venta dice su keko; lo demas, el del token. Lo atrasado que la base ignoro no movio nada.
aviso as (
  select e.propietario, lower(coalesce(nullif(trim(e.datos->>'keko'), ''), t.keko)) as keko, e.recibido_en, e.cantidad,
         case when e.tipo_evento = 'recuperar' and coalesce((e.datos->>'automatico')::boolean, false) then 'caducada' else e.tipo_evento end as tipo,
         coalesce((e.resultado->>'por_asignar')::boolean, false) as por_asignar
    from public.eventos_sniper e left join public.tokens_sniper t on t.id = e.token_id
   where e.tipo_evento in ('publicar', 'venta', 'recuperar') and not coalesce((e.resultado->>'ignorada')::boolean, false)
),
actividad as (
  select k.keko, v.desde, max(a.recibido_en) as ultimo,
         coalesce(sum(a.cantidad) filter (where a.tipo = 'publicar'), 0)  as publicadas,
         coalesce(sum(a.cantidad) filter (where a.tipo = 'venta'), 0)     as vendidas,
         coalesce(sum(a.cantidad) filter (where a.tipo = 'venta' and a.por_asignar), 0) as por_asignar,
         coalesce(sum(a.cantidad) filter (where a.tipo = 'recuperar'), 0) as retiradas,
         coalesce(sum(a.cantidad) filter (where a.tipo = 'caducada'), 0)  as caducadas
    from kekos k
   cross join (select greatest(p.desde, now() - make_interval(days => p.dias)) as desde from p) v
    left join aviso a on a.propietario = k.propietario and a.keko = lower(k.keko) and a.recibido_en >= v.desde
   group by k.propietario, k.keko, v.desde
),
diferencia as (
  select d.*, (d.resuelta_en is not null and d.habria_corregido_en is null
                 and d.resuelta_en - d.primera_vez < make_interval(mins => p.pasajera_min)) as pasajera,
         coalesce(d.detalle->>'nombre', 'Sprite ' || d.sprite_id) || coalesce(' #' || d.numero_ltd, '') as furni,
         case d.caso
           when 'sin_publicar'    then 'Falta en la mano y esta a la venta (se perdio un publicar)'
           when 'precio_distinto' then 'A la venta con otro precio u hora'
           when 'volvieron'       then 'La app la tiene publicada y en Habbo esta en la mano'
           when 'sin_oferta'      then 'La app la tiene publicada y ya no esta a la venta ni en la mano'
           when 'sin_registrar'   then 'A la venta en Habbo y la app no la tiene en ese keko'
           else 'LTD que no se sabe si es de suelo o de pared' end as que,
         -- Lo que habria hecho, unidad por unidad.
         (select string_agg(
                   format(case when d.caso = 'sin_publicar' then 'publicar %s und del lote %s a %s cr, publicada el %s'
                               else 'lote %2$s (%1$s und): a %3$s cr, publicada el %4$s' end,
                          c->>'cantidad', c->>'lote_id', c->>'precio',
                          coalesce(to_char((c->>'publicado_en')::timestamptz at time zone p.zona, 'DD-MM HH24:MI'), 'sin hora'))
                   || case when d.caso = 'precio_distinto'
                           then format(' (la app decia %s %s, %s)', c->>'precio_antes', case when c->>'moneda_antes' = 'lingos' then 'L' else 'cr' end,
                                       coalesce(to_char((c->>'publicado_antes')::timestamptz at time zone p.zona, 'DD-MM HH24:MI'), 'sin hora')) else '' end, '; ')
            from jsonb_array_elements(coalesce(d.correccion, d.detalle->'correccion', '[]'::jsonb)) c) as cambio
    from public.mercadillo_diferencias d cross join p
   where d.ultima_vez > now() - make_interval(days => p.dias)
),
filas as (
  select keko, 0 as orden, now() as momento, 'FOTO' as estado, null::text as furni, null::integer as und,
         case
           when leida_en is null then 'Todavia no llego su foto del Mercadillo'
           else format('Leida hace %s min (inventario, hace %s min): %s ofertas. Cuadran %s · sin publicar %s · otro precio u hora %s · volvieron %s · sin oferta %s · sin registrar %s',
                       round(extract(epoch from now() - leida_en) / 60), round(extract(epoch from now() - inventario_en) / 60), ofertas,
                       r->>'cuadran', r->>'sin_publicar', r->>'precio_distinto', r->>'volvieron', r->>'sin_oferta', r->>'sin_registrar')
                || case when (r->>'dudosos')::integer > 0 then ' · dudosos ' || (r->>'dudosos') else '' end
                || case when (r->>'publicadas_sin_sprite')::integer > 0 then ' · publicadas que no se pueden comparar (sin sprite) ' || (r->>'publicadas_sin_sprite') else '' end
                || case when errores > 0 then format(' · OJO: %s oferta(s) con error', errores) else '' end
                || coalesce((select format(' · pasajeras sin listar %s', count(*)) from diferencia d
                              where d.pasajera and d.propietario = foto.propietario and lower(d.keko) = lower(foto.keko) having count(*) > 0), '')
         end as detalle
    from foto
  union all
  select keko, 1, now(), 'ACTIVIDAD', null, null,
         format('Desde el %s: %s publicadas · %s vendidas%s · %s retiradas · %s caducadas que volvieron solas. %s',
                to_char(desde at time zone (select zona from p), 'DD-MM HH24:MI'), publicadas, vendidas,
                case when por_asignar > 0 then format(' (%s sin lote, por asignar)', por_asignar) else '' end, retiradas, caducadas,
                coalesce('Ultimo aviso: ' || to_char(ultimo at time zone (select zona from p), 'DD-MM HH24:MI') || '.', 'Sin avisos todavia.'))
    from actividad
  union all
  select d.keko, case when d.habria_corregido_en is not null then 2 when d.resuelta_en is null then 3 else 4 end, d.primera_vez,
         case when d.habria_corregido_en is not null then 'LA CORREGIRIA SOLA' else 'Solo aviso' end
           || case when d.resuelta_en is null then ' · sigue asi' else ' · ya cuadra' end,
         d.furni, d.unidades,
         d.que || '. '
           || case when d.cambio is not null then 'Habria hecho: ' || d.cambio || '. ' else '' end
           || case when d.habria_corregido_en is not null then format('Con el Mercadillo leido a las %s y el inventario recibido a las %s. ',
                     to_char(d.habria_leida_en at time zone (select zona from p), 'DD-MM HH24:MI:SS'),
                     to_char(d.habria_inventario_en at time zone (select zona from p), 'DD-MM HH24:MI:SS')) else '' end
           || case when d.habria_corregido_en is null and d.caso in ('sin_publicar', 'precio_distinto') then
                case d.detalle->>'freno' when 'no_cuadra' then 'No la toca: mano + a la venta no suman lo mismo en Habbo y en la app. '
                                         when 'evento_posterior' then 'No la toca: ese furni se movio despues de las fotos. '
                                         when 'foto_incompleta' then 'No la toca: la foto traia ofertas con error. '
                                         when 'ltd_sin_numero' then 'No la toca: es un LTD sin numero en la app. ' else '' end else '' end
           || format('Habbo %s en la mano y %s a la venta; la app %s y %s. ', coalesce(d.detalle->'habbo'->>'mano', '?'), coalesce(d.detalle->'habbo'->>'venta', '?'),
                     coalesce(d.detalle->'app'->>'mano', '?'), coalesce(d.detalle->'app'->>'venta', '?'))
           || format('Visto en %s foto(s)', d.veces)
           || coalesce(', hasta el ' || to_char(d.resuelta_en at time zone (select zona from p), 'DD-MM HH24:MI'), '') || '.'
    from diferencia d where not d.pasajera
)
select keko, to_char(momento at time zone (select zona from p), 'DD-MM HH24:MI') as hora_colombia, estado, furni, und, detalle
  from filas
 order by lower(keko), orden, momento desc, furni;
