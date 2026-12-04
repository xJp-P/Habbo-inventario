-- =============================================================================
-- Habbo Inventario — Publicar sin carrera con la foto del inventario (v2.1.1)
-- Requiere 20261018000000_precio_kekos_manuales (y las anteriores).
-- Cómo aplicarlo: Supabase → SQL Editor → pega este archivo completo → Run.
-- Es una sola transacción del editor y se puede ejecutar más de una vez.
--
-- Lo que se vio el 04-12-2026 (reporte del Sniper, Fase 27.86): una oferta del Mercadillo
-- caduca a las 168 h y el furni vuelve a la mano, pero la app solo lo devuelve a Comprado con
-- una foto del inventario que lo traiga (migracion 21). Si el Sniper lo vuelve a publicar
-- antes de esa foto (el Sofa del 26-11: 23 s despues de caducar; la foto sale tras 30 s sin
-- cambios y detras de los eventos) o sin haberlo visto volver (el Reloj del 01-12), el evento
-- publicar no encontraba nada en Comprado y se rechazaba: el lote seguia en Publicado con la
-- fecha y el precio de la oferta vieja. Ademas el Sniper guarda lo rechazado y lo reintenta
-- en otra sesion: el 04-12 entro la publicacion del 26-11 y puso en Publicado un sofa que
-- estaba en la mano. Desde aqui, el evento publicar:
--
--   1. Toma primero lo que esta en la mano en el keko del Sniper; despues REUTILIZA lo que
--      ese keko tiene publicado con la oferta ya caducada (a la hora de Habbo de la nueva
--      publicacion, con 2 min de margen): toma la hora, el precio y la moneda nuevos y conserva
--      keko, costo y notas. Si es una parte, el lote se divide. Lo del Sniper antes que lo
--      tuyo, lo mas antiguo antes y un LTD al final. Despues, lo que esta en la mano sin keko.
--   2. Nunca toma unidades de OTRO keko (como recuperar y las ventas desde la migracion 19).
--      Si no hay nada, el rechazo dice cuantas tiene la app en otros kekos. Un token que aun
--      no aprendio su keko sigue como antes.
--   3. Una publicacion atrasada cuya oferta ya caduco, si despues de caducar llego una foto
--      del inventario de ese keko (la foto ya dijo donde esta el furni), se registra como
--      procesada sin tocar nada: «ignorada», causa «caducada». Sin esa foto (el Sniper estuvo
--      sin conexion y manda su cola en orden: compra, publicar, venta) se registra como antes
--      y la venta que venga detras casa con su lote.
--
-- oferta_caducada_en(publicado_en, momento): ¿esa oferta ya habia caducado en ese momento?
-- La respuesta al Sniper trae `reciclados` y, en el caso 3, `ignorada`, `causa` y `motivo`
-- (el Sniper lee la respuesta como un documento: los campos nuevos no le afectan).
-- No cambia ninguna tabla.
-- =============================================================================

-- ─── 0. Comprobación: 20261018000000 ya está aplicada ───────────────────────

do $$
begin
  if to_regprocedure('public.cambiar_precio_lista(bigint, text, numeric, text, numeric, integer, bigint)') is null then
    raise exception 'Falta ejecutar antes 20261018000000_precio_kekos_manuales.sql (y las anteriores, en orden).';
  end if;
end;
$$;

-- ─── 1. ¿La oferta ya habia caducado en ese momento? ────────────────────────
-- Como oferta_caducada (migracion 21), pero en un momento dado y no ahora. Sin fecha (lotes
-- muy antiguos) cuenta como caducada.

create or replace function public.oferta_caducada_en(p_publicado_en timestamptz, p_momento timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_publicado_en is null or p_publicado_en <= p_momento - public.caducidad_mercadillo();
$$;

-- ─── 2. Poner en Publicado unidades de un lote en la mano ───────────────────
-- Uso interno. Todo el lote, o una parte que se divide (lote nuevo con origen_id). Lo mismo
-- que hacia publicar antes; el keko pasa a ser el del Sniper si lo sabe.

create or replace function public._sniper_publicar_en_mano(
  p_id bigint, p_toma integer, p_lista numeric, p_moneda text, p_publicado timestamptz, p_keko text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.compras%rowtype;
  v_nuevo bigint;
begin
  select * into l from public.compras where id = p_id for update;
  if p_toma = l.cantidad then
    update public.compras
       set estado = 'publicado', pendiente = false, precio_lista = p_lista, moneda_lista = p_moneda,
           publicado_en = p_publicado, publicado_por = 'sniper', keko = coalesce(p_keko, keko)
     where id = l.id;
    return jsonb_build_object('lote_id', l.id, 'cantidad', p_toma, 'dividido', false);
  end if;
  update public.compras set cantidad = cantidad - p_toma where id = l.id;
  insert into public.compras (propietario, furni_id, estado, cantidad, moneda_compra, precio_compra,
                              fecha_compra, origen_id, fuente, pendiente, instancia, sprite_id, notas,
                              precio_lista, moneda_lista, publicado_en, publicado_por, keko)
  values (l.propietario, l.furni_id, 'publicado', p_toma, l.moneda_compra, l.precio_compra,
          l.fecha_compra, l.id, l.fuente, false, l.instancia, l.sprite_id, l.notas,
          p_lista, p_moneda, p_publicado, 'sniper', coalesce(p_keko, l.keko))
  returning id into v_nuevo;
  return jsonb_build_object('lote_id', v_nuevo, 'origen_id', l.id, 'cantidad', p_toma, 'dividido', true);
end;
$$;

-- ─── 3. Reutilizar lo publicado con la oferta caducada ──────────────────────
-- Uso interno. El furni volvio a la mano sin que la foto lo devolviera y el Sniper lo publico
-- otra vez: el lote (o la parte, que se divide) es la oferta nueva. Conserva keko, costo,
-- notas y numero LTD; cambia la hora, el precio, la moneda y quien lo publico. Devuelve
-- tambien lo que tenia antes.

create or replace function public._sniper_reciclar_publicado(
  p_id bigint, p_toma integer, p_lista numeric, p_moneda text, p_publicado timestamptz, p_keko text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.compras%rowtype;
  v_nuevo bigint;
  v_antes jsonb;
begin
  select * into l from public.compras where id = p_id for update;
  v_antes := jsonb_build_object('reciclado', true, 'publicado_en_anterior', l.publicado_en,
                                'precio_anterior', l.precio_lista, 'moneda_anterior', coalesce(l.moneda_lista, 'creditos'),
                                'publicado_por_anterior', l.publicado_por);
  if p_toma = l.cantidad then
    update public.compras
       set precio_lista = p_lista, moneda_lista = p_moneda, publicado_en = p_publicado,
           publicado_por = 'sniper', keko = coalesce(p_keko, keko)
     where id = l.id;
    return jsonb_build_object('lote_id', l.id, 'cantidad', p_toma, 'dividido', false) || v_antes;
  end if;
  update public.compras set cantidad = cantidad - p_toma where id = l.id;
  insert into public.compras (propietario, furni_id, estado, cantidad, moneda_compra, precio_compra,
                              fecha_compra, origen_id, fuente, pendiente, instancia, sprite_id, notas,
                              precio_lista, moneda_lista, publicado_en, publicado_por, keko, numero_ltd)
  values (l.propietario, l.furni_id, 'publicado', p_toma, l.moneda_compra, l.precio_compra,
          l.fecha_compra, l.id, l.fuente, false, l.instancia, l.sprite_id, l.notas,
          p_lista, p_moneda, p_publicado, 'sniper', coalesce(p_keko, l.keko), l.numero_ltd)
  returning id into v_nuevo;
  return jsonb_build_object('lote_id', v_nuevo, 'origen_id', l.id, 'cantidad', p_toma, 'dividido', true) || v_antes;
end;
$$;

-- ─── 4. El evento publicar ──────────────────────────────────────────────────

create or replace function public._sniper_publicar(t public.tokens_sniper, e jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cantidad integer := coalesce(nullif(e->>'cantidad', '')::integer, 1);
  v_moneda text := lower(coalesce(nullif(e->>'moneda', ''), 'creditos'));
  v_lista numeric;
  v_furni bigint;
  v_resta integer;
  v_toma integer;
  v_lote jsonb;
  v_lotes jsonb := '[]'::jsonb;
  v_reciclados jsonb := '[]'::jsonb;
  l public.compras%rowtype;
  v_publicado timestamptz;
  v_foto timestamptz;
  v_asignadas integer;
  v_otros text;
begin
  v_lista := public._numero_evento(e, 'precio_lista');
  if v_lista is null or v_lista < 0 then
    raise exception 'Falta precio_lista (numero mayor o igual a 0).';
  end if;
  if v_cantidad < 1 then raise exception 'La cantidad debe ser mayor o igual a 1.'; end if;
  if v_moneda not in ('creditos', 'lingos') then raise exception 'Moneda no valida: usa creditos o lingos.'; end if;
  -- La hora en que Habbo confirmo la publicacion; sin ella (o ilegible, o en el futuro),
  -- la de llegada. Las ventas se cruzan con esta hora.
  v_publicado := public._instante_evento(e, 'fecha');
  if v_publicado is null or v_publicado > now() or v_publicado < timestamptz '2020-01-01 00:00:00+00' then
    v_publicado := now();
  end if;

  v_furni := public._sniper_furni(t.propietario, e, false);
  if v_furni is null then
    raise exception 'No hay stock del sprite % para publicar.', coalesce(e->>'sprite_id', '?');
  end if;

  -- 3. Atrasada: su oferta ya caduco y despues llego una foto de este keko. La foto ya dijo
  -- donde esta el furni: no se toca nada y el Sniper la quita de su cola (no es un error).
  if t.keko is not null then
    select max(i.recibido_en) into v_foto
      from public.inventario_habbo i
     where i.propietario = t.propietario and lower(i.keko) = lower(t.keko);
    if v_foto is not null and v_foto >= v_publicado + public.caducidad_mercadillo() then
      return jsonb_build_object('furni_id', v_furni, 'cantidad', 0, 'faltante', 0,
                                'precio_lista', v_lista, 'moneda', v_moneda, 'lotes', '[]'::jsonb,
                                'reciclados', '[]'::jsonb, 'publicado_en', v_publicado, 'ventas_asignadas', 0,
                                'ignorada', true, 'causa', 'caducada',
                                'motivo', format('La oferta de esta publicacion caduco el %s y despues llego el inventario de %s (%s): no se toca nada.',
                                                 to_char((v_publicado + public.caducidad_mercadillo()) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS "UTC"'),
                                                 t.keko, to_char(v_foto at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS "UTC"')));
    end if;
  end if;

  v_resta := v_cantidad;

  -- 1a. Lo que esta en la mano en el keko del Sniper (con lo por revisar), lo mas antiguo primero.
  if t.keko is not null then
    for l in
      select * from public.compras
       where propietario = t.propietario and furni_id = v_furni and estado = 'comprado'
         and lower(keko) = lower(t.keko)
       order by fecha_compra asc nulls first, id asc
       for update
    loop
      exit when v_resta = 0;
      v_toma := least(l.cantidad, v_resta);
      v_lotes := v_lotes || public._sniper_publicar_en_mano(l.id, v_toma, v_lista, v_moneda, v_publicado, t.keko);
      v_resta := v_resta - v_toma;
    end loop;

    -- 1b. Lo que ese keko tiene publicado con la oferta caducada a la hora de la nueva (2 min de
    -- margen): volvio a la mano sin que la foto lo devolviera. Lo del Sniper primero, lo mas
    -- antiguo primero, un LTD al final.
    for l in
      select * from public.compras
       where propietario = t.propietario and furni_id = v_furni and estado = 'publicado'
         and lower(keko) = lower(t.keko)
         and public.oferta_caducada_en(publicado_en, v_publicado + interval '2 minutes')
       order by case when numero_ltd is null then 0 else 1 end,
                case when publicado_por = 'manual' then 1 else 0 end,
                publicado_en asc nulls first, id asc
       for update
    loop
      exit when v_resta = 0;
      v_toma := least(l.cantidad, v_resta);
      v_lote := public._sniper_reciclar_publicado(l.id, v_toma, v_lista, v_moneda, v_publicado, t.keko);
      v_lotes := v_lotes || v_lote;
      v_reciclados := v_reciclados || v_lote;
      v_resta := v_resta - v_toma;
    end loop;
  end if;

  -- 1c. Lo que esta en la mano sin keko. Un token que aun no aprendio su keko toma, como
  -- antes, lo sin keko primero y despues el de cualquier keko.
  for l in
    select * from public.compras
     where propietario = t.propietario and furni_id = v_furni and estado = 'comprado'
       and (keko is null or t.keko is null)
     order by case when keko is null then 0 else 1 end, fecha_compra asc nulls first, id asc
     for update
  loop
    exit when v_resta = 0;
    v_toma := least(l.cantidad, v_resta);
    v_lotes := v_lotes || public._sniper_publicar_en_mano(l.id, v_toma, v_lista, v_moneda, v_publicado, t.keko);
    v_resta := v_resta - v_toma;
  end loop;

  if v_resta = v_cantidad then
    -- 2. Nunca de otro keko: el rechazo dice lo que la app tiene en otros kekos.
    if t.keko is not null then
      select string_agg(format('%s en %s', x.unidades, x.keko), ', ' order by x.keko) into v_otros
        from (select keko, sum(cantidad)::integer as unidades from public.compras
               where propietario = t.propietario and furni_id = v_furni and estado = 'comprado'
                 and keko is not null and lower(keko) <> lower(t.keko)
               group by keko) x;
    end if;
    raise exception '%', format('No hay stock disponible del sprite %s para publicar', coalesce(e->>'sprite_id', '?'))
      || case when t.keko is not null then format(' en el keko %s ni sin keko', t.keko) else '' end || '.'
      || case when v_otros is not null
              then format(' La app tiene en la mano en otros kekos: %s (si se movió, resuélvelo en la Auditoría).', v_otros)
              else '' end;
  end if;
  v_asignadas := public._reintentar_ventas(t.propietario, v_furni);
  return jsonb_build_object('furni_id', v_furni, 'cantidad', v_cantidad - v_resta, 'faltante', v_resta,
                            'precio_lista', v_lista, 'moneda', v_moneda, 'lotes', v_lotes,
                            'reciclados', v_reciclados, 'publicado_en', v_publicado, 'ventas_asignadas', v_asignadas);
end;
$$;

-- ─── 5. Permisos ────────────────────────────────────────────────────────────

revoke execute on function public.oferta_caducada_en(timestamptz, timestamptz) from public, anon;
grant execute on function public.oferta_caducada_en(timestamptz, timestamptz) to authenticated;
revoke execute on function public._sniper_publicar_en_mano(bigint, integer, numeric, text, timestamptz, text) from public, anon, authenticated;
revoke execute on function public._sniper_reciclar_publicado(bigint, integer, numeric, text, timestamptz, text) from public, anon, authenticated;
revoke execute on function public._sniper_publicar(public.tokens_sniper, jsonb) from public, anon, authenticated;
