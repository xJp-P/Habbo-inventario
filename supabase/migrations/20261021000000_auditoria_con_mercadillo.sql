-- =============================================================================
-- Habbo Inventario — La Auditoría con el Mercadillo y sus botones (v2.2.0, fase 3)
-- Requiere 20261020000000_foto_mercadillo (y las anteriores).
-- Cómo aplicarlo: Supabase → SQL Editor → pega este archivo completo → Run.
-- Es una sola transacción del editor y se puede ejecutar más de una vez.
--
-- La migracion anterior guarda la foto de lo que hay a la venta y la compara. Esta lleva esa
-- comparacion a la Auditoria de la app y le da los botones que faltaban. NADA se corrige solo:
-- todo lo de aqui lo decides tu con un clic.
--
--   Leer
--   1. auditoria_con_mercadillo(p_keko): lo de auditoria_inventario y, ademas, el Mercadillo de
--      ese keko con lo que la app necesita para dibujarlo: desde cuando se ve cada diferencia,
--      si hubo un evento del Sniper despues de las fotos, los datos de cada lote, las cuentas de
--      cada furni y las ofertas que quitaste de la auditoria.
--   2. resumen_auditoria_mercadillo(): lo mismo, de todos los kekos y solo lo que cuenta en el
--      numero del menu y en los avisos.
--   3. mercadillo_en_vivo(): la foto del Mercadillo entra en Realtime, como la del inventario.
--
--   Resolver (cada una vuelve a comparar antes de tocar nada: si lo que viste ya cambio, 409)
--   4. publicar_oferta: a la venta en Habbo y en la app todavia en la mano. Pasa a Publicado con
--      el precio y la hora de Habbo.
--   5. corregir_oferta: la misma unidad con otro precio, otra hora o (LTD) sin su numero.
--   6. resolver_sin_oferta: publicada en la app y ya no a la venta: volvio a la mano, esta en
--      otro keko o se borra. (Si se vendio, vender_lote de siempre.)
--   7. agregar_publicada: a la venta en Habbo y la app no la tiene: entra ya publicada, con su
--      costo.
--   8. quitar_ofertas: no es mercancia: esas ofertas salen de la auditoria (y vuelven si quieres).
-- =============================================================================

-- ─── 0. Comprobación: 20261020000000 ya está aplicada ───────────────────────

do $$
begin
  if to_regprocedure('public._comparar_mercadillo(uuid, text)') is null then
    raise exception 'Falta ejecutar antes 20261020000000_foto_mercadillo.sql (y las anteriores, en orden).';
  end if;
end;
$$;

-- ─── 1. Las ofertas que quitaste de la auditoria ─────────────────────────────
-- Una oferta de Habbo no cambia de precio ni de furni: su id basta. Se van solas con la foto
-- del keko (limpieza profunda de un token) y cuando la oferta ya no existe.

create table if not exists public.exclusiones_mercadillo (
  propietario uuid not null default auth.uid() references auth.users (id) on delete cascade,
  keko        text not null,
  offer_id    bigint not null,
  creado_en   timestamptz not null default now(),
  primary key (propietario, keko, offer_id),
  foreign key (propietario, keko) references public.mercadillo_habbo (propietario, keko) on delete cascade on update cascade
);

alter table public.exclusiones_mercadillo enable row level security;
drop policy if exists "exclusiones del mercadillo propias" on public.exclusiones_mercadillo;
create policy "exclusiones del mercadillo propias" on public.exclusiones_mercadillo for select to authenticated
  using (propietario = auth.uid());
revoke all on public.exclusiones_mercadillo from anon, authenticated;
grant select on public.exclusiones_mercadillo to authenticated;

-- ─── 2. La foto del Mercadillo, en vivo ──────────────────────────────────────

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mercadillo_habbo') then
    alter publication supabase_realtime add table public.mercadillo_habbo;
  end if;
end;
$$;

create or replace function public.mercadillo_en_vivo()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (select 1 from pg_catalog.pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mercadillo_habbo');
$$;

-- ─── 3. Lo que la app necesita de un keko ────────────────────────────────────
-- Uso interno. `recientes`: los furnis con un evento del Sniper mas nuevo que la foto del
-- inventario (lo recien movido, que esa foto todavia no trae). `mercadillo`: NULL sin foto; si
-- no, la comparacion y, en cada furni:
--   primera_vez       desde cuando se ve esa diferencia (la bitacora); null si salio despues
--   evento_en         el ultimo evento del Sniper despues de cualquiera de las dos fotos
--   vendidas_despues  unidades que la app vendio despues de leer el Mercadillo (sin_registrar)
--   quitadas          ofertas de ese furni que quitaste de la auditoria (sin_registrar, dudoso)
--   lotes             con su precio, su hora, quien la publico y si caduco
--   correccion        con el numero LTD de la oferta, si solo puede ser uno
--   ofertas           con su numero LTD (la comparacion no lo trae) y si la quitaste

-- Las ofertas de una fila de la comparacion, con el numero LTD que traian en la foto.
create or replace function public._ofertas_con_numero(p_ofertas jsonb, p_foto jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(e || jsonb_build_object('numero_ltd',
           (select x->'numero_ltd' from jsonb_array_elements(p_foto) x where x->'offer_id' = e->'offer_id' limit 1)) order by i), '[]'::jsonb)
    from jsonb_array_elements(coalesce(p_ofertas, '[]'::jsonb)) with ordinality t(e, i);
$$;

create or replace function public._auditoria_extras(p_propietario uuid, p_keko text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c jsonb := public._comparar_mercadillo(p_propietario, p_keko);
  m public.mercadillo_habbo%rowtype;
  v_inventario timestamptz;
  v_corte timestamptz;
  v_recientes jsonb;
  v_furnis jsonb;
  v_cuentas jsonb;
  v_quitadas jsonb;
begin
  select max(i.recibido_en) into v_inventario from public.inventario_habbo i
   where i.propietario = p_propietario and lower(i.keko) = lower(p_keko);

  select coalesce(jsonb_agg(jsonb_build_object('sprite_id', x.sprite_id, 'en', x.en) order by x.sprite_id), '[]'::jsonb) into v_recientes
    from (select e.sprite_id, max(e.recibido_en) as en
            from public.eventos_sniper e left join public.tokens_sniper k on k.id = e.token_id
           where e.propietario = p_propietario and e.sprite_id is not null and e.recibido_en > v_inventario
             and lower(coalesce(e.datos->>'keko', k.keko, p_keko)) = lower(p_keko)
           group by e.sprite_id) x;
  if v_c is null then return jsonb_build_object('recientes', v_recientes, 'mercadillo', null); end if;

  select * into m from public.mercadillo_habbo x where x.propietario = p_propietario and lower(x.keko) = lower(p_keko)
   order by x.recibido_en desc limit 1;
  v_corte := least(m.leida_en, v_inventario);

  with ofertas as (
    select (x->>'offer_id')::bigint as offer_id, (x->>'sprite_id')::integer as sprite_id,
           coalesce(x->>'tipo', public._tipo_de_oferta(p_propietario, p_keko, (x->>'sprite_id')::integer, (x->>'numero_ltd')::integer)) as tipo,
           (x->>'precio_lista')::numeric as precio, (x->>'numero_ltd')::integer as ltd,
           exists (select 1 from public.exclusiones_mercadillo e where e.propietario = p_propietario and e.keko = m.keko
                    and e.offer_id = (x->>'offer_id')::bigint) as quitada
      from jsonb_array_elements(m.ofertas) x
     where (x->>'caduca_en') is null or (x->>'caduca_en')::timestamptz > now()
  ),
  lotes as (
    select c.*, f.sprite_id as sprite, f.tipo
      from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
     where c.propietario = p_propietario and lower(c.keko) = lower(p_keko) and f.sprite_id is not null
  ),
  movidos as (
    select e.sprite_id, max(e.recibido_en) as en
      from public.eventos_sniper e left join public.tokens_sniper k on k.id = e.token_id
     where e.propietario = p_propietario and e.recibido_en > v_corte
       and lower(coalesce(e.datos->>'keko', k.keko, p_keko)) = lower(p_keko)
     group by e.sprite_id
  ),
  filas as (
    select f, n, (f->>'sprite_id')::integer as sprite_id, f->>'tipo' as tipo, (f->>'numero_ltd')::integer as ltd, f->>'caso' as caso
      from jsonb_array_elements(v_c->'furnis') with ordinality t(f, n)
  )
  select coalesce(jsonb_agg(x.f || jsonb_build_object(
      'primera_vez', (select min(d.primera_vez) from public.mercadillo_diferencias d
                       where d.propietario = p_propietario and lower(d.keko) = lower(p_keko) and d.resuelta_en is null
                         and d.sprite_id = x.sprite_id and d.tipo is not distinct from x.tipo
                         and d.numero_ltd is not distinct from x.ltd and d.caso = x.caso),
      'evento_en', (select v.en from movidos v where v.sprite_id = x.sprite_id))
    || case when x.caso in ('volvieron', 'sin_oferta') then jsonb_build_object('lotes',
         (select coalesce(jsonb_agg(e || jsonb_build_object('precio_lista', l.precio_lista, 'moneda_lista', coalesce(l.moneda_lista, 'creditos'),
                                                             'publicado_en', l.publicado_en, 'publicado_por', l.publicado_por, 'numero_ltd', l.numero_ltd,
                                                             'caducada', public.oferta_caducada(l.publicado_en)) order by o), '[]'::jsonb)
            from jsonb_array_elements(x.f->'lotes') with ordinality q(e, o) join lotes l on l.id = (e->>'lote_id')::bigint)) else '{}'::jsonb end
    || case when x.caso in ('sin_registrar', 'dudoso') then jsonb_build_object(
         'quitadas', (select count(*) from ofertas o where o.quitada and o.sprite_id = x.sprite_id and coalesce(o.tipo, '') in (coalesce(x.tipo, ''), 'dudoso')),
         'vendidas_despues', (select coalesce(sum(l.cantidad), 0) from lotes l where l.estado = 'vendido' and l.sprite = x.sprite_id and l.tipo = x.tipo
                                and l.publicado_en is not null and coalesce(l.vendido_en, l.actualizado_en) > m.leida_en),
         'ofertas', (select coalesce(jsonb_agg(e || jsonb_build_object('quitada', coalesce((select o.quitada from ofertas o where o.offer_id = (e->>'offer_id')::bigint), false)) order by i), '[]'::jsonb)
                       from jsonb_array_elements(public._ofertas_con_numero(x.f->'ofertas', m.ofertas)) with ordinality q(e, i)))
       when x.caso = 'sin_publicar' then jsonb_build_object('ofertas', public._ofertas_con_numero(x.f->'ofertas', m.ofertas)) else '{}'::jsonb end
    -- El numero de una unidad que la app tiene publicada sin el: solo si a ese precio hay una
    -- unica oferta con un numero que la app no tiene en este keko.
    || case when x.caso = 'precio_distinto' and x.ltd is null then jsonb_build_object('correccion',
         (select jsonb_agg(e || jsonb_build_object('numero_ltd', case when (e->>'cantidad')::integer = 1 then
                   (select min(o.ltd) from ofertas o
                     where o.sprite_id = x.sprite_id and o.tipo = x.tipo and o.precio = (e->>'precio')::numeric and o.ltd is not null
                       and not exists (select 1 from lotes l where l.sprite = o.sprite_id and l.tipo = o.tipo and l.numero_ltd = o.ltd and l.estado in ('comprado', 'publicado'))
                    having count(*) = 1) end) order by i)
            from jsonb_array_elements(x.f->'correccion') with ordinality q(e, i))) else '{}'::jsonb end
    order by x.n), '[]'::jsonb)
    into v_furnis from filas x;

  -- Las cuentas de cada furni con algo a la venta (en Habbo o en la app): la tarjeta las muestra.
  with ofertas as (
    select (x->>'sprite_id')::integer as sprite_id,
           coalesce(x->>'tipo', public._tipo_de_oferta(p_propietario, p_keko, (x->>'sprite_id')::integer, (x->>'numero_ltd')::integer)) as tipo, count(*)::integer as n
      from jsonb_array_elements(m.ofertas) x
     where (x->>'caduca_en') is null or (x->>'caduca_en')::timestamptz > now() group by 1, 2
  ),
  lotes as (
    select f.sprite_id, f.tipo, coalesce(sum(c.cantidad) filter (where c.estado = 'comprado'), 0)::integer as mano,
           coalesce(sum(c.cantidad) filter (where c.estado = 'publicado'), 0)::integer as venta
      from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
     where c.propietario = p_propietario and lower(c.keko) = lower(p_keko) and f.sprite_id is not null and c.estado in ('comprado', 'publicado')
     group by 1, 2
  ),
  mano as (
    select (x->>'sprite_id')::integer as sprite_id, x->>'tipo' as tipo, sum((x->>'cantidad')::integer)::integer as n
      from public.inventario_habbo i cross join lateral jsonb_array_elements(i.furnis) x
     where i.propietario = p_propietario and lower(i.keko) = lower(p_keko) group by 1, 2
  )
  select coalesce(jsonb_agg(jsonb_build_object('sprite_id', k.sprite_id, 'tipo', k.tipo,
           'habbo', jsonb_build_object('mano', coalesce(h.n, 0), 'venta', coalesce(o.n, 0)),
           'app', jsonb_build_object('mano', coalesce(l.mano, 0), 'venta', coalesce(l.venta, 0))) order by k.sprite_id, k.tipo), '[]'::jsonb)
    into v_cuentas
    from (select sprite_id, tipo from ofertas where tipo is not null union select sprite_id, tipo from lotes where venta > 0) k
    left join ofertas o on o.sprite_id = k.sprite_id and o.tipo = k.tipo
    left join lotes l on l.sprite_id = k.sprite_id and l.tipo = k.tipo
    left join mano h on h.sprite_id = k.sprite_id and h.tipo = k.tipo;

  select coalesce(jsonb_agg(jsonb_build_object('offer_id', e.offer_id, 'sprite_id', (x->>'sprite_id')::integer, 'tipo', x->>'tipo',
           'precio', (x->>'precio_lista')::numeric, 'numero_ltd', (x->>'numero_ltd')::integer,
           'furni_id', f.id, 'nombre', f.nombre) order by f.nombre nulls last, e.offer_id), '[]'::jsonb)
    into v_quitadas
    from public.exclusiones_mercadillo e
    join lateral jsonb_array_elements(m.ofertas) x on (x->>'offer_id')::bigint = e.offer_id
    left join lateral (select g.id, g.nombre from public.furnis g where g.propietario = p_propietario and g.sprite_id = (x->>'sprite_id')::integer
                        and (x->>'tipo' is null or g.tipo = x->>'tipo') order by g.id limit 1) f on true
   where e.propietario = p_propietario and e.keko = m.keko;

  return jsonb_build_object('recientes', v_recientes,
    'mercadillo', v_c || jsonb_build_object('furnis', v_furnis, 'cuentas', v_cuentas, 'quitadas', v_quitadas));
end;
$$;

-- ─── 4. Para la app ──────────────────────────────────────────────────────────

create or replace function public.auditoria_con_mercadillo(p_keko text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  -- Sin sesion o sin ese keko, el mismo error de siempre.
  v := public.auditoria_inventario(p_keko);
  if v->>'keko' is null then return v || jsonb_build_object('recientes', '[]'::jsonb, 'mercadillo', null); end if;
  return v || public._auditoria_extras(auth.uid(), v->>'keko');
end;
$$;

-- Todos los kekos de una vez, sin lo que no cuenta (furnis sin registrar, costos, lotes...).
create or replace function public.resumen_auditoria_mercadillo()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_inv record;
  v_c jsonb;
  v_lista jsonb := '[]'::jsonb;
begin
  if v_uid is null then raise exception using errcode = 'PT401', message = 'Inicia sesión para ver la auditoría.'; end if;
  for v_inv in select keko, recibido_en from public.inventario_habbo where propietario = v_uid order by recibido_en desc loop
    v_c := public._comparar_inventario(v_uid, v_inv.keko);
    v_lista := v_lista || (jsonb_build_object('keko', v_inv.keko, 'recibido_en', v_inv.recibido_en, 'resumen', v_c->'resumen',
      'filas', (select coalesce(jsonb_agg(jsonb_build_object('sprite_id', f->'sprite_id', 'tipo', f->'tipo', 'furni_id', f->'furni_id', 'nombre', f->'nombre',
                                                             'categoria', f->'categoria', 'diferencia', f->'diferencia', 'habbo', f->'habbo', 'app', f->'app')), '[]'::jsonb)
                  from jsonb_array_elements(v_c->'filas') f where f->>'categoria' in ('sobrante', 'faltante', 'ltd')))
      || public._auditoria_extras(v_uid, v_inv.keko));
  end loop;
  return jsonb_build_object('kekos', v_lista);
end;
$$;

-- ─── 5. Antes de resolver: que la diferencia siga siendo la que viste ────────
-- Uso interno. Bloquea los lotes de ese furni en el keko y devuelve la fila de la comparacion.

create or replace function public._diferencia_mercadillo(p_propietario uuid, p_keko text, p_sprite_id integer, p_tipo text, p_numero_ltd integer, p_casos text[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_c jsonb;
  v_filas jsonb;
begin
  if p_propietario is null then raise exception using errcode = 'PT401', message = 'Inicia sesión para resolver la auditoría.'; end if;
  if nullif(trim(coalesce(p_keko, '')), '') is null or p_sprite_id is null or coalesce(p_tipo, '') not in ('suelo', 'pared') then
    raise exception using errcode = 'PT400', message = 'Falta el keko o el furni.';
  end if;
  perform 1 from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
   where c.propietario = p_propietario and lower(c.keko) = lower(p_keko) and f.sprite_id = p_sprite_id and f.tipo = p_tipo
     and c.estado in ('comprado', 'publicado')
     for update of c;
  v_c := public._comparar_mercadillo(p_propietario, p_keko);
  if v_c is null then
    raise exception using errcode = 'PT404', message = format('Todavía no llegó el Mercadillo del keko %s.', p_keko);
  end if;
  select jsonb_agg(case when f ? 'ofertas' then f || jsonb_build_object('ofertas', public._ofertas_con_numero(f->'ofertas', m.ofertas)) else f end) into v_filas
    from jsonb_array_elements(v_c->'furnis') f
    left join lateral (select x.ofertas from public.mercadillo_habbo x where x.propietario = p_propietario and lower(x.keko) = lower(p_keko)
                        order by x.recibido_en desc limit 1) m on true
   where (f->>'sprite_id')::integer = p_sprite_id and f->>'tipo' = p_tipo
     and (f->>'numero_ltd')::integer is not distinct from p_numero_ltd and f->>'caso' = any(p_casos);
  if v_filas is null then
    raise exception using errcode = 'PT409', message = 'Esa diferencia ya no está: pulsa «Comparar de nuevo».';
  end if;
  return v_filas;
end;
$$;

-- ─── 6. A la venta en Habbo y en la app todavia en la mano ───────────────────
-- p_ofertas: las que viste. Los lotes que salen, en el orden de publicar; precio y hora, los de
-- Habbo. Un LTD que la app tiene sin numero lo recibe de su oferta.

create or replace function public.publicar_oferta(p_keko text, p_sprite_id integer, p_tipo text, p_ofertas bigint[], p_numero_ltd integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_f jsonb;
  v_leida timestamptz;
  v_lotes jsonb := '[]'::jsonb;
  v_uno jsonb;
  v_id bigint;
  e jsonb;
begin
  v_f := public._diferencia_mercadillo(v_uid, p_keko, p_sprite_id, p_tipo, p_numero_ltd, array['sin_publicar'])->0;
  if coalesce(array(select unnest(p_ofertas) order by 1), '{}'::bigint[])
       <> array(select (o->>'offer_id')::bigint from jsonb_array_elements(v_f->'ofertas') o order by 1) then
    raise exception using errcode = 'PT409', message = 'Lo que hay a la venta cambió: pulsa «Comparar de nuevo».';
  end if;
  select x.leida_en into v_leida from public.mercadillo_habbo x
   where x.propietario = v_uid and lower(x.keko) = lower(p_keko) order by x.recibido_en desc limit 1;

  if exists (select 1 from jsonb_array_elements(v_f->'ofertas') o where o->>'numero_ltd' is not null) and p_numero_ltd is null then
    for e in select o from jsonb_array_elements(v_f->'ofertas') o order by (o->>'publicado_en')::timestamptz asc nulls first, (o->>'offer_id')::bigint loop
      select c.id into v_id from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
       where c.propietario = v_uid and lower(c.keko) = lower(p_keko) and f.sprite_id = p_sprite_id and f.tipo = p_tipo
         and c.estado = 'comprado' and c.numero_ltd is null
       order by c.fecha_compra asc nulls first, c.id asc limit 1;
      v_uno := public._sniper_publicar_en_mano(v_id, 1, (e->>'precio')::numeric, 'creditos', coalesce((e->>'publicado_en')::timestamptz, v_leida), null);
      update public.compras set numero_ltd = (e->>'numero_ltd')::integer where id = (v_uno->>'lote_id')::bigint and e->>'numero_ltd' is not null;
      v_lotes := v_lotes || v_uno;
    end loop;
  else
    for e in select x from jsonb_array_elements(v_f->'correccion') x loop
      v_lotes := v_lotes || public._sniper_publicar_en_mano((e->>'lote_id')::bigint, (e->>'cantidad')::integer, (e->>'precio')::numeric, 'creditos',
                                                            coalesce((e->>'publicado_en')::timestamptz, v_leida), null);
    end loop;
  end if;
  -- Una venta que llego mientras faltaba esta publicacion ya puede casar con ella.
  return jsonb_build_object('furni_id', (v_f->>'furni_id')::bigint, 'nombre', v_f->>'nombre', 'keko', p_keko,
                            'cantidad', (v_f->>'unidades')::integer, 'lotes', v_lotes,
                            'ventas', public._reintentar_ventas(v_uid, (v_f->>'furni_id')::bigint));
end;
$$;

-- ─── 7. La misma unidad con otro precio, otra hora o sin su numero LTD ───────
-- p_cambios: los que viste, [{ lote_id, cantidad, precio, publicado_en, numero_ltd? }]. Una parte
-- de un lote se divide (lote nuevo con origen_id). No cambia quien la publico.

create or replace function public.corregir_oferta(p_keko text, p_sprite_id integer, p_tipo text, p_cambios jsonb, p_numero_ltd integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_f jsonb;
  x jsonb;
  v_numero integer;
  v_cant integer;
  v_id bigint;
  v_lotes jsonb := '[]'::jsonb;
  l public.compras%rowtype;
begin
  v_f := public._diferencia_mercadillo(v_uid, p_keko, p_sprite_id, p_tipo, p_numero_ltd, array['precio_distinto'])->0;
  if p_cambios is null or jsonb_typeof(p_cambios) <> 'array' or jsonb_array_length(p_cambios) = 0 then
    raise exception using errcode = 'PT400', message = 'Falta qué corregir.';
  end if;
  for x in select e from jsonb_array_elements(p_cambios) e loop
    if not exists (select 1 from jsonb_array_elements(v_f->'correccion') e
                    where e->'lote_id' = x->'lote_id' and e->'cantidad' = x->'cantidad' and (e->>'precio')::numeric = (x->>'precio')::numeric
                      and (e->>'publicado_en')::timestamptz is not distinct from (x->>'publicado_en')::timestamptz)
       or (select count(*) from jsonb_array_elements(p_cambios) y where y - 'numero_ltd' = x - 'numero_ltd') > 1 then
      raise exception using errcode = 'PT409', message = 'Lo que hay a la venta cambió: pulsa «Comparar de nuevo».';
    end if;
    v_numero := (x->>'numero_ltd')::integer;
    v_cant := (x->>'cantidad')::integer;
    select * into l from public.compras where id = (x->>'lote_id')::bigint and propietario = v_uid for update;
    if v_numero is not null then
      if l.numero_ltd is not null or v_cant <> 1
         or not exists (select 1 from public.mercadillo_habbo m cross join lateral jsonb_array_elements(m.ofertas) o
                         where m.propietario = v_uid and lower(m.keko) = lower(p_keko) and (o->>'sprite_id')::integer = p_sprite_id
                           and (o->>'numero_ltd')::integer = v_numero and (o->>'precio_lista')::numeric = (x->>'precio')::numeric)
         or exists (select 1 from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
                     where c.propietario = v_uid and lower(c.keko) = lower(p_keko) and f.sprite_id = p_sprite_id and f.tipo = p_tipo
                       and c.estado in ('comprado', 'publicado') and c.numero_ltd = v_numero) then
        raise exception using errcode = 'PT409', message = format('No se puede poner el número #%s a ese lote: pulsa «Comparar de nuevo».', v_numero);
      end if;
    end if;
    if v_cant = l.cantidad then
      update public.compras
         set precio_lista = (x->>'precio')::numeric, moneda_lista = 'creditos', numero_ltd = coalesce(v_numero, numero_ltd),
             publicado_en = coalesce((x->>'publicado_en')::timestamptz, publicado_en)
       where id = l.id;
      v_id := l.id;
    else
      update public.compras set cantidad = cantidad - v_cant where id = l.id;
      insert into public.compras (propietario, furni_id, estado, cantidad, moneda_compra, precio_compra,
                                  fecha_compra, origen_id, fuente, pendiente, instancia, sprite_id, notas,
                                  precio_lista, moneda_lista, publicado_en, publicado_por, keko, numero_ltd)
      values (l.propietario, l.furni_id, 'publicado', v_cant, l.moneda_compra, l.precio_compra,
              l.fecha_compra, l.id, l.fuente, false, l.instancia, l.sprite_id, l.notas,
              (x->>'precio')::numeric, 'creditos', coalesce((x->>'publicado_en')::timestamptz, l.publicado_en), l.publicado_por, l.keko, v_numero)
      returning id into v_id;
    end if;
    v_lotes := v_lotes || jsonb_build_object('lote_id', v_id, 'cantidad', v_cant, 'dividido', v_id <> l.id);
  end loop;
  return jsonb_build_object('furni_id', (v_f->>'furni_id')::bigint, 'nombre', v_f->>'nombre', 'keko', p_keko, 'lotes', v_lotes);
end;
$$;

-- ─── 8. Publicada en la app y ya no a la venta ───────────────────────────────
-- p_lotes: [{ lote_id, cantidad }]. p_accion:
--   'volvio'  esta en la mano (la foto del inventario la trae de mas): vuelve a Comprado
--   'mover'   esta en otro keko: pasa a Comprado en p_hacia
--   'borrar'  ya no existe: se descuenta, sin venta ni perdida (como dar_de_baja)

create or replace function public.resolver_sin_oferta(
  p_keko text, p_sprite_id integer, p_tipo text, p_accion text, p_lotes jsonb, p_hacia text default null, p_numero_ltd integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_filas jsonb;
  v_hacia text := nullif(trim(coalesce(p_hacia, '')), '');
  v_total integer;
  v_cant integer;
  v_destino bigint;
  v_lotes jsonb := '[]'::jsonb;
  x jsonb;
  l public.compras%rowtype;
begin
  if coalesce(p_accion, '') not in ('volvio', 'mover', 'borrar') then
    raise exception using errcode = 'PT400', message = 'No se sabe qué hacer con esas unidades.';
  end if;
  v_filas := public._diferencia_mercadillo(v_uid, p_keko, p_sprite_id, p_tipo, p_numero_ltd,
                                           case when p_accion = 'volvio' then array['volvieron'] else array['volvieron', 'sin_oferta'] end);
  if p_lotes is null or jsonb_typeof(p_lotes) <> 'array' or jsonb_array_length(p_lotes) = 0
     or exists (select 1 from jsonb_array_elements(p_lotes) e where coalesce((e->>'cantidad')::integer, 0) < 1)
     or (select count(distinct e->'lote_id') from jsonb_array_elements(p_lotes) e) <> jsonb_array_length(p_lotes) then
    raise exception using errcode = 'PT400', message = 'Falta de qué lote y cuántas unidades.';
  end if;
  if p_accion = 'mover' then
    if v_hacia is null or length(v_hacia) > 60 then
      raise exception using errcode = 'PT400', message = 'Falta el keko donde están (hasta 60 caracteres).';
    end if;
    -- El mismo keko escrito con otras mayusculas es el que ya conoces.
    v_hacia := coalesce((select k.nombre from (select t.keko as nombre from public.tokens_sniper t where t.propietario = v_uid
                                               union all select i.keko from public.inventario_habbo i where i.propietario = v_uid
                                               union all select q.nombre from public.kekos q where q.propietario = v_uid) k
                          where lower(k.nombre) = lower(v_hacia) limit 1), v_hacia);
    if lower(v_hacia) = lower(p_keko) then
      raise exception using errcode = 'PT400', message = 'El keko de origen y el de destino son el mismo.';
    end if;
    if not exists (select 1 from public.tokens_sniper t where t.propietario = v_uid and lower(t.keko) = lower(v_hacia))
       and not exists (select 1 from public.inventario_habbo i where i.propietario = v_uid and lower(i.keko) = lower(v_hacia))
       and not exists (select 1 from public.kekos q where q.propietario = v_uid and lower(q.nombre) = lower(v_hacia)) then
      insert into public.kekos (propietario, nombre) values (v_uid, v_hacia);
    end if;
  end if;

  -- Solo unidades que de verdad ya no estan a la venta, y no mas de las que faltan.
  select sum((e->>'cantidad')::integer) into v_total from jsonb_array_elements(p_lotes) e;
  if v_total > (select sum((f->>'unidades')::integer) from jsonb_array_elements(v_filas) f)
     or exists (select 1 from jsonb_array_elements(p_lotes) e
                 where not exists (select 1 from jsonb_array_elements(v_filas->0->'lotes') q
                                    where q->'lote_id' = e->'lote_id' and (q->>'cantidad')::integer >= (e->>'cantidad')::integer)) then
    raise exception using errcode = 'PT409', message = 'Lo que hay a la venta cambió: pulsa «Comparar de nuevo».';
  end if;

  for x in select e from jsonb_array_elements(p_lotes) with ordinality t(e, n) order by n loop
    v_cant := (x->>'cantidad')::integer;
    select * into l from public.compras where id = (x->>'lote_id')::bigint and propietario = v_uid for update;
    v_destino := null;
    if p_accion = 'borrar' then
      if v_cant = l.cantidad then delete from public.compras where id = l.id;
      else update public.compras set cantidad = cantidad - v_cant where id = l.id; end if;
    else
      v_destino := public._devolver_lote_publicado(l.id, v_cant, case when p_accion = 'mover' then v_hacia else l.keko end);
    end if;
    v_lotes := v_lotes || jsonb_build_object('desde_lote', l.id, 'hacia_lote', v_destino, 'cantidad', v_cant);
  end loop;
  return jsonb_build_object('furni_id', l.furni_id, 'keko', p_keko, 'accion', p_accion, 'hacia', v_hacia, 'cantidad', v_total, 'lotes', v_lotes);
end;
$$;

-- ─── 9. A la venta en Habbo y la app no la tiene ─────────────────────────────
-- Entra ya publicada: con tu costo y, de Habbo, el precio y la hora. Un lote por precio (y por
-- numero LTD). El furni se busca por su sprite; si la app no lo tiene, se crea con su nombre
-- oficial (lo pone el servidor local desde el catalogo).

create or replace function public.agregar_publicada(
  p_keko text, p_sprite_id integer, p_tipo text, p_ofertas bigint[], p_costo numeric, p_moneda text default 'creditos',
  p_nombre text default null, p_classname text default null, p_revision integer default null, p_fecha date default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_f jsonb;
  v_keko text;
  v_leida timestamptz;
  v_furni bigint;
  v_creado boolean := false;
  v_id bigint;
  v_ids bigint[] := '{}';
  v_precio numeric; v_hora timestamptz; v_ult_precio numeric; v_ult_hora timestamptz;
  o jsonb;
begin
  v_f := public._diferencia_mercadillo(v_uid, p_keko, p_sprite_id, p_tipo, null, array['sin_registrar'])->0;
  if coalesce(cardinality(p_ofertas), 0) = 0 then
    raise exception using errcode = 'PT400', message = 'Falta qué ofertas agregar.';
  end if;
  if p_costo is null or p_costo < 0 then
    raise exception using errcode = 'PT400', message = 'Escribe el costo por unidad (0 si fue un regalo).';
  end if;
  if coalesce(p_moneda, '') not in ('creditos', 'lingos') then
    raise exception using errcode = 'PT400', message = 'La moneda debe ser creditos o lingos.';
  end if;
  if (select count(*) from jsonb_array_elements(v_f->'ofertas') x where (x->>'offer_id')::bigint = any(p_ofertas)) <> cardinality(p_ofertas) then
    raise exception using errcode = 'PT409', message = 'Lo que hay a la venta cambió: pulsa «Comparar de nuevo».';
  end if;
  select x.keko, x.leida_en into v_keko, v_leida from public.mercadillo_habbo x
   where x.propietario = v_uid and lower(x.keko) = lower(p_keko) order by x.recibido_en desc limit 1;

  select id into v_furni from public.furnis where propietario = v_uid and sprite_id = p_sprite_id and tipo = p_tipo order by id limit 1;
  if v_furni is null then
    -- Uno que ya tenias sin sprite, por su clase o su nombre: se completa.
    select id into v_furni from public.furnis where propietario = v_uid and sprite_id is null
       and (classname = p_classname or lower(nombre) = lower(trim(p_nombre))) order by id limit 1;
    if v_furni is not null then
      update public.furnis set sprite_id = p_sprite_id, tipo = p_tipo where id = v_furni;
    else
      insert into public.furnis (propietario, nombre, classname, revision, sprite_id, tipo)
      values (v_uid, coalesce(nullif(trim(p_nombre), ''), format('Sprite %s (%s)', p_sprite_id, p_tipo)), p_classname, p_revision, p_sprite_id, p_tipo)
      returning id into v_furni;
      v_creado := true;
    end if;
  end if;

  for o in select x from jsonb_array_elements(v_f->'ofertas') x where (x->>'offer_id')::bigint = any(p_ofertas)
            order by (x->>'precio')::numeric, (x->>'publicado_en')::timestamptz nulls first, (x->>'offer_id')::bigint loop
    v_precio := (o->>'precio')::numeric;
    v_hora := coalesce((o->>'publicado_en')::timestamptz, v_leida);
    if o->>'numero_ltd' is null and v_id is not null and v_ult_precio = v_precio and v_hora - v_ult_hora <= interval '5 minutes' then
      update public.compras set cantidad = cantidad + 1 where id = v_id;
      continue;
    end if;
    insert into public.compras (propietario, furni_id, estado, cantidad, moneda_compra, precio_compra, fecha_compra, notas,
                                precio_lista, moneda_lista, publicado_en, publicado_por, keko, numero_ltd)
    values (v_uid, v_furni, 'publicado', 1, p_moneda, p_costo, least(coalesce(p_fecha, current_date), v_hora::date),
            'Agregada desde la Auditoría del Mercadillo', v_precio, 'creditos', v_hora, 'sniper', v_keko, (o->>'numero_ltd')::integer)
    returning id into v_id;
    v_ids := v_ids || v_id;
    v_ult_precio := v_precio; v_ult_hora := v_hora;
    if o->>'numero_ltd' is not null then v_id := null; end if;
  end loop;
  return jsonb_build_object('furni_id', v_furni, 'furni_creado', v_creado, 'keko', v_keko, 'cantidad', cardinality(p_ofertas), 'lotes', to_jsonb(v_ids),
                            'ventas', public._reintentar_ventas(v_uid, v_furni));
end;
$$;

-- ─── 10. «Quitar de la auditoría» de una oferta (y volver a incluirla) ───────

create or replace function public.quitar_ofertas(p_keko text, p_ofertas bigint[], p_quitar boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  m public.mercadillo_habbo%rowtype;
  v_n integer;
begin
  if v_uid is null then raise exception using errcode = 'PT401', message = 'Inicia sesión para resolver la auditoría.'; end if;
  if coalesce(cardinality(p_ofertas), 0) = 0 then
    raise exception using errcode = 'PT400', message = 'Falta qué ofertas quitar.';
  end if;
  select * into m from public.mercadillo_habbo x where x.propietario = v_uid and lower(x.keko) = lower(trim(coalesce(p_keko, '')))
   order by x.recibido_en desc limit 1;
  if not found then
    raise exception using errcode = 'PT404', message = format('Todavía no llegó el Mercadillo del keko %s.', coalesce(p_keko, ''));
  end if;
  if coalesce(p_quitar, true) then
    insert into public.exclusiones_mercadillo (propietario, keko, offer_id)
    select v_uid, m.keko, (x->>'offer_id')::bigint from jsonb_array_elements(m.ofertas) x where (x->>'offer_id')::bigint = any(p_ofertas)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    -- Las de ofertas que ya no existen no sirven de nada.
    delete from public.exclusiones_mercadillo e where e.propietario = v_uid and e.keko = m.keko
       and not exists (select 1 from jsonb_array_elements(m.ofertas) x where (x->>'offer_id')::bigint = e.offer_id);
  else
    delete from public.exclusiones_mercadillo e where e.propietario = v_uid and e.keko = m.keko and e.offer_id = any(p_ofertas);
    get diagnostics v_n = row_count;
  end if;
  return jsonb_build_object('keko', m.keko, 'quitar', coalesce(p_quitar, true), 'ofertas', v_n);
end;
$$;

-- ─── 11. Permisos ────────────────────────────────────────────────────────────

revoke execute on function public._ofertas_con_numero(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public._auditoria_extras(uuid, text) from public, anon, authenticated;
revoke execute on function public._diferencia_mercadillo(uuid, text, integer, text, integer, text[]) from public, anon, authenticated;
revoke execute on function public.mercadillo_en_vivo() from public, anon;
revoke execute on function public.auditoria_con_mercadillo(text) from public, anon;
revoke execute on function public.resumen_auditoria_mercadillo() from public, anon;
revoke execute on function public.publicar_oferta(text, integer, text, bigint[], integer) from public, anon;
revoke execute on function public.corregir_oferta(text, integer, text, jsonb, integer) from public, anon;
revoke execute on function public.resolver_sin_oferta(text, integer, text, text, jsonb, text, integer) from public, anon;
revoke execute on function public.agregar_publicada(text, integer, text, bigint[], numeric, text, text, text, integer, date) from public, anon;
revoke execute on function public.quitar_ofertas(text, bigint[], boolean) from public, anon;

grant execute on function public.mercadillo_en_vivo() to authenticated;
grant execute on function public.auditoria_con_mercadillo(text) to authenticated;
grant execute on function public.resumen_auditoria_mercadillo() to authenticated;
grant execute on function public.publicar_oferta(text, integer, text, bigint[], integer) to authenticated;
grant execute on function public.corregir_oferta(text, integer, text, jsonb, integer) to authenticated;
grant execute on function public.resolver_sin_oferta(text, integer, text, text, jsonb, text, integer) to authenticated;
grant execute on function public.agregar_publicada(text, integer, text, bigint[], numeric, text, text, text, integer, date) to authenticated;
grant execute on function public.quitar_ofertas(text, bigint[], boolean) to authenticated;
