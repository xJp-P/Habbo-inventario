-- =============================================================================
-- Habbo Inventario — El precio de lo publicado en un keko manual (v2.1.0)
-- Requiere 20261017000000_regreso_mercadillo (y las anteriores).
-- Cómo aplicarlo: Supabase → SQL Editor → pega este archivo completo → Run.
-- Es una sola transacción del editor y se puede ejecutar más de una vez.
--
-- En un keko manual (uno que no es de ningún Sniper) los precios del Mercadillo los llevas
-- tú, pero un lote publicado no se podía cambiar: había que retirarlo y volver a publicarlo.
-- Desde aquí:
--
--   1. es_keko_manual(p_keko): el mismo criterio que listar_kekos. Un keko es de un Sniper
--      si algún token lo aprendió (aunque esté revocado) o si llegó su inventario; si no, es
--      manual. Sin distinguir mayúsculas (un keko es una cuenta de Habbo).
--   2. cambiar_precio_lista: cambia el precio de lo publicado de un furni en un keko manual,
--      de las unidades a un precio y moneda dados (o de un solo lote), de lo publicado hace
--      más tiempo a lo más nuevo. Si son menos unidades que las de un lote, el lote se
--      divide: se queda con las demás a su precio y la parte va a un lote nuevo (origen_id)
--      con el mismo keko, fecha de publicación y quién lo publicó. La fecha de publicación
--      no cambia: el orden en que se venden sigue igual.
--
-- En un keko con Sniper se niega: ese precio lo controla el Sniper desde Habbo. El precio
-- nuevo va en créditos (el Mercadillo de Habbo vende en créditos), entero y mayor que 0.
-- No cambia ninguna tabla ni ninguna función anterior.
-- =============================================================================

-- ─── 0. Comprobación: 20261017000000 ya está aplicada ───────────────────────

do $$
begin
  if to_regprocedure('public.devolver_del_mercadillo(text, bigint, integer)') is null then
    raise exception 'Falta ejecutar antes 20261017000000_regreso_mercadillo.sql (y las anteriores, en orden).';
  end if;
end;
$$;

-- ─── 1. ¿Es un keko manual? ─────────────────────────────────────────────────
-- security invoker: con la seguridad por filas, cada usuario solo ve sus tokens y sus
-- inventarios. Sin nombre no es un keko (lo sin keko no es manual).

create or replace function public.es_keko_manual(p_keko text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select nullif(trim(coalesce(p_keko, '')), '') is not null
     and not exists (select 1 from public.tokens_sniper t where lower(t.keko) = lower(trim(p_keko)))
     and not exists (select 1 from public.inventario_habbo i where lower(i.keko) = lower(trim(p_keko)));
$$;

-- ─── 2. Cambiar el precio de lista de lo publicado ──────────────────────────
-- p_precio_lista y p_moneda_lista: el precio que tiene ahora (el que viste en la app). Si
-- mientras tanto cambió, no hay unidades a ese precio y se avisa en vez de tocar otras.
-- p_cantidad: cuántas (todas si no se indica). p_lote_id: solo ese lote.

create or replace function public.cambiar_precio_lista(
  p_furni_id bigint, p_keko text, p_precio_lista numeric, p_moneda_lista text,
  p_precio_nuevo numeric, p_cantidad integer default null, p_lote_id bigint default null)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  l public.compras%rowtype;
  v_keko text := nullif(trim(coalesce(p_keko, '')), '');
  v_total integer;
  v_cant integer;
  v_resta integer;
  v_toma integer;
  v_nuevo bigint;
  v_lotes jsonb := '[]'::jsonb;
  v_actual text;
begin
  if v_keko is null then
    raise exception using errcode = 'PT400', message = 'Elige el keko: el precio solo se cambia en un keko manual.';
  end if;
  if p_moneda_lista is null or p_moneda_lista not in ('creditos', 'lingos') then
    raise exception using errcode = 'PT400', message = 'La moneda del precio actual debe ser creditos o lingos.';
  end if;
  if p_precio_lista is null then
    raise exception using errcode = 'PT400', message = 'Falta el precio de lista actual.';
  end if;
  if p_precio_nuevo is null or p_precio_nuevo < 1 or p_precio_nuevo <> trunc(p_precio_nuevo) then
    raise exception using errcode = 'PT400', message = 'El precio de lista nuevo debe ser un número entero de créditos mayor que 0.';
  end if;
  if not public.es_keko_manual(v_keko) then
    raise exception using errcode = 'PT409',
      message = format('En %s el precio lo controla el Sniper: si lo cambias en Habbo (retirar y volver a publicar), el Sniper lo registra solo.', v_keko);
  end if;
  if p_moneda_lista = 'creditos' and p_precio_lista = p_precio_nuevo then
    raise exception using errcode = 'PT400', message = 'Es el mismo precio que ya tiene.';
  end if;

  perform 1 from public.furnis where id = p_furni_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'Ese furni no existe.'; end if;

  v_actual := format('%s %s', p_precio_lista, case when p_moneda_lista = 'lingos' then 'L' else 'cr' end);
  select coalesce(sum(cantidad), 0) into v_total
    from public.compras
   where furni_id = p_furni_id and estado = 'publicado' and lower(keko) = lower(v_keko)
     and precio_lista = p_precio_lista and moneda_lista = p_moneda_lista
     and (p_lote_id is null or id = p_lote_id);
  if v_total = 0 then
    raise exception using errcode = 'PT409',
      message = format('Ya no hay unidades de ese furni publicadas a %s en %s: recarga la app y vuelve a intentarlo.', v_actual, v_keko);
  end if;

  v_cant := coalesce(p_cantidad, v_total);
  if v_cant < 1 then raise exception using errcode = 'PT400', message = 'La cantidad debe ser mayor o igual a 1.'; end if;
  if v_cant > v_total then
    raise exception using errcode = 'PT400',
      message = format('Solo hay %s unidad(es) publicadas a %s en %s.', v_total, v_actual, v_keko);
  end if;

  v_resta := v_cant;
  for l in
    select * from public.compras
     where furni_id = p_furni_id and estado = 'publicado' and lower(keko) = lower(v_keko)
       and precio_lista = p_precio_lista and moneda_lista = p_moneda_lista
       and (p_lote_id is null or id = p_lote_id)
     order by publicado_en asc nulls first, id asc
     for update
  loop
    exit when v_resta = 0;
    v_toma := least(l.cantidad, v_resta);
    if v_toma = l.cantidad then
      update public.compras set precio_lista = p_precio_nuevo, moneda_lista = 'creditos' where id = l.id;
      v_lotes := v_lotes || jsonb_build_object('lote_id', l.id, 'cantidad', v_toma, 'dividido_de', null);
    else
      -- Una parte: el lote se queda con las demas a su precio y la parte va a un lote nuevo.
      update public.compras set cantidad = cantidad - v_toma where id = l.id;
      insert into public.compras (propietario, furni_id, estado, cantidad, moneda_compra, precio_compra,
                                  fecha_compra, origen_id, fuente, pendiente, instancia, sprite_id, notas,
                                  precio_lista, moneda_lista, publicado_en, publicado_por, keko)
      values (l.propietario, l.furni_id, 'publicado', v_toma, l.moneda_compra, l.precio_compra,
              l.fecha_compra, l.id, l.fuente, false, l.instancia, l.sprite_id, l.notas,
              p_precio_nuevo, 'creditos', l.publicado_en, l.publicado_por, l.keko)
      returning id into v_nuevo;
      v_lotes := v_lotes || jsonb_build_object('lote_id', v_nuevo, 'cantidad', v_toma, 'dividido_de', l.id);
    end if;
    v_resta := v_resta - v_toma;
  end loop;

  return jsonb_build_object('furni_id', p_furni_id, 'keko', v_keko, 'cantidad', v_cant,
    'precio_anterior', p_precio_lista, 'moneda_anterior', p_moneda_lista, 'precio_nuevo', p_precio_nuevo,
    'lotes', v_lotes);
end;
$$;

-- ─── 3. Permisos ─────────────────────────────────────────────────────────────

revoke execute on function public.es_keko_manual(text) from public, anon;
grant execute on function public.es_keko_manual(text) to authenticated;
revoke execute on function public.cambiar_precio_lista(bigint, text, numeric, text, numeric, integer, bigint) from public, anon;
grant execute on function public.cambiar_precio_lista(bigint, text, numeric, text, numeric, integer, bigint) to authenticated;
