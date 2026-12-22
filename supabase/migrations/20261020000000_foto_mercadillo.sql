-- =============================================================================
-- Habbo Inventario — La foto del Mercadillo, en observación (v2.2.0, fase 1)
-- Requiere 20261019000000_publicar_lo_caducado (y las anteriores).
-- Cómo aplicarlo: Supabase → SQL Editor → pega este archivo completo → Run.
-- Es una sola transacción del editor y se puede ejecutar más de una vez.
--
-- Lo que se vio el 21-12-2026 (La Heladera Ocre de -JDark): la foto del inventario devolvio
-- el lote a Comprado, el keko lo volvio a publicar y ese evento publicar nunca llego. La app
-- decia «en la mano 1» y Habbo 0, y nada podia aclararlo: la app solo sabe lo que hay a la
-- venta por los eventos. Desde aqui el Sniper puede mandar tambien lo que hay A LA VENTA:
--
--   1. auditar_mercadillo(token_sniper, keko, hotel, leida_en, ofertas): la foto de las
--      ofertas activas de un keko, una por unidad. Se guarda la ultima de cada keko
--      (mercadillo_habbo) y se compara con lo publicado y lo comprado de ese keko.
--   2. _comparar_mercadillo: por furni (y numero de LTD), las cuatro cuentas (Habbo en la
--      mano y a la venta, la app en la mano y a la venta) y que caso es:
--        sin_publicar    falta en la mano y sobra a la venta: se perdio un publicar
--        precio_distinto la misma unidad a otro precio o a otra hora
--        volvieron       sobra en la mano y falta a la venta
--        sin_oferta      falta a la venta y no esta en la mano (casi siempre, una venta en camino)
--        sin_registrar   a la venta en Habbo y la app no la tiene en ese keko
--        dudoso          un LTD que no se sabe si es de suelo o de pared
--   3. mercadillo_diferencias: cada diferencia, desde cuando se ve, cuantas fotos la han
--      visto, y si la app la HABRIA corregido sola, como y con que dos fotos.
--
-- La foto del inventario sale con calma (30 s sin cambios, 2 min entre fotos), asi que la del
-- Mercadillo suele llegar antes. Por eso el Sniper la REENVIA, con el mismo leida_en, tras cada
-- foto del inventario con cambios: se compara otra vez, pero sigue siendo la misma lectura.
--
-- OBSERVACION: esta migracion NO cambia ningun lote. «automatico» dice lo que se corregiria
-- solo cuando se encienda (otra migracion), y solo es true si:
--   - es sin_publicar o precio_distinto;
--   - mano + a la venta suman lo mismo en Habbo y en la app (una venta, una compra o una foto
--     atrasada descuadran la suma);
--   - no hay nada de ese furni mas nuevo que las DOS fotos: ni un evento del Sniper ni un
--     cambio en sus lotes (con dos fotos viejas la suma podria cuadrar por casualidad);
--   - la foto vino sin elementos con error, y un LTD casa por su numero.
-- Los kekos manuales no tienen foto, y lo que esta sin keko solo se informa.
--
-- La limpieza profunda de un token (migracion 16) borra tambien lo de estas dos tablas.
-- =============================================================================

-- ─── 0. Comprobación: 20261019000000 ya está aplicada ───────────────────────

do $$
begin
  if to_regprocedure('public.oferta_caducada_en(timestamptz, timestamptz)') is null then
    raise exception 'Falta ejecutar antes 20261019000000_publicar_lo_caducado.sql (y las anteriores, en orden).';
  end if;
end;
$$;

-- ─── 1. Tablas ───────────────────────────────────────────────────────────────

create table if not exists public.mercadillo_habbo (
  propietario uuid not null default auth.uid() references auth.users (id) on delete cascade,
  keko        text not null check (length(trim(keko)) between 1 and 60),
  token_id    bigint references public.tokens_sniper (id) on delete set null,
  -- Cuando se leyo en Habbo (reloj del bot, nunca despues de recibirla) y cuando llego.
  leida_en    timestamptz not null,
  recibido_en timestamptz not null default now(),
  -- Elementos que no se entendieron: con alguno, la foto esta incompleta.
  errores     integer not null default 0,
  -- [{ offer_id, sprite_id, tipo ('suelo'|'pared'|null), precio_lista, caduca_en, numero_ltd }]
  ofertas     jsonb not null default '[]'::jsonb,
  primary key (propietario, keko)
);

create table if not exists public.mercadillo_diferencias (
  id                  bigint generated always as identity primary key,
  propietario         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  keko                text not null,
  sprite_id           integer not null,
  tipo                text,
  numero_ltd          integer,
  caso                text not null check (caso in ('sin_publicar', 'precio_distinto', 'volvieron', 'sin_oferta', 'sin_registrar', 'dudoso')),
  unidades            integer not null,
  automatico          boolean not null default false,
  detalle             jsonb not null,
  primera_vez         timestamptz not null default now(),
  ultima_vez          timestamptz not null default now(),
  veces               integer not null default 1,
  -- La primera vez que se habria corregido sola, y como.
  habria_corregido_en timestamptz,
  correccion          jsonb,
  -- La primera foto que ya no la trae.
  resuelta_en         timestamptz
);

create unique index if not exists mercadillo_diferencias_abierta
  on public.mercadillo_diferencias (propietario, lower(keko), sprite_id, coalesce(tipo, ''), coalesce(numero_ltd, 0), caso)
  where resuelta_en is null;

-- La hora que mando el bot, tal cual: con ella se reconoce un reenvio de la misma lectura.
alter table public.mercadillo_habbo add column if not exists leida_bot bigint;
-- Las dos fotos con las que la habria corregido: cuando se leyo el Mercadillo y cuando llego el inventario.
alter table public.mercadillo_diferencias add column if not exists habria_leida_en timestamptz;
alter table public.mercadillo_diferencias add column if not exists habria_inventario_en timestamptz;

alter table public.mercadillo_habbo       enable row level security;
alter table public.mercadillo_diferencias enable row level security;

drop policy if exists "mercadillo propio" on public.mercadillo_habbo;
create policy "mercadillo propio" on public.mercadillo_habbo for select to authenticated
  using (propietario = auth.uid());
drop policy if exists "diferencias propias" on public.mercadillo_diferencias;
create policy "diferencias propias" on public.mercadillo_diferencias for select to authenticated
  using (propietario = auth.uid());

-- Solo se escriben desde auditar_mercadillo.
revoke all on public.mercadillo_habbo, public.mercadillo_diferencias from anon, authenticated;
grant select on public.mercadillo_habbo, public.mercadillo_diferencias to authenticated;

-- ─── 2. El espacio de una oferta que llego sin tipo ──────────────────────────
-- Solo pasa con un LTD cuyo sprite existe en suelo y pared. El unico furni con ese sprite en
-- la app o, si hay de los dos, el que tenga en ese keko un lote con ese numero. NULL si la app
-- no conoce el sprite; 'dudoso' si no se puede saber.

create or replace function public._tipo_de_oferta(p_propietario uuid, p_keko text, p_sprite integer, p_ltd integer)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_tipos text[];
begin
  v_tipos := array(select distinct f.tipo from public.furnis f where f.propietario = p_propietario and f.sprite_id = p_sprite);
  if cardinality(v_tipos) <= 1 then return v_tipos[1]; end if;
  v_tipos := array(select distinct f.tipo
                     from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
                    where c.propietario = p_propietario and f.sprite_id = p_sprite and c.estado in ('comprado', 'publicado')
                      and lower(c.keko) = lower(p_keko) and p_ltd is not null and c.numero_ltd = p_ltd);
  return case when cardinality(v_tipos) = 1 then v_tipos[1] else 'dudoso' end;
end;
$$;

-- ─── 3. Casar ofertas con lotes publicados ───────────────────────────────────
-- Pura: no mira ninguna tabla. Cada oferta es una unidad y cada lote tiene varias.
--   p_lotes   [{ lote_id, cantidad, precio (creditos; null si es en lingos), publicado_en }]
--   p_ofertas [{ offer_id, precio, publicado_en (null si no se sabe) }]
-- Cuatro vueltas: 1) mismo precio y misma hora (5 min de margen: el plazo de Habbo viene en
-- minutos enteros); 2) mismo precio, la hora mas cercana; 3) misma hora, otro precio (es la
-- misma oferta); 4) lo que queda, por orden de hora.
-- Si sobran ofertas, sobran las mas nuevas (lo que se acaba de publicar); si sobran lotes,
-- los mas antiguos (lo que ya volvio o se vendio).
--   → { iguales, cambios: [{ lote_id, cantidad, que ('precio'|'hora'|'precio_y_hora'), precio, publicado_en }],
--       ofertas: [las que sobran], lotes: [{ lote_id, cantidad } que sobran] }

create or replace function public._casar_ofertas(p_lotes jsonb, p_ofertas jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  c_margen constant numeric := 300;   -- segundos
  l_id bigint[]; l_queda integer[]; l_precio numeric[]; l_hora numeric[];
  o_id bigint[]; o_precio numeric[]; o_hora numeric[]; o_lote integer[];
  n_l integer; n_o integer; v_paso integer; i integer; j integer; k integer;
  v_mejor integer; v_dif numeric; v_menor numeric; v_sobran integer; v_resta integer; v_que text;
  v_iguales integer := 0;
  v_grupos jsonb := '[]'::jsonb;
  g jsonb;
  v_encontrado boolean;
begin
  select array_agg(x.id order by x.hora nulls first, x.id), array_agg(x.cantidad order by x.hora nulls first, x.id),
         array_agg(x.precio order by x.hora nulls first, x.id), array_agg(x.hora order by x.hora nulls first, x.id), count(*)
    into l_id, l_queda, l_precio, l_hora, n_l
    from (select (e->>'lote_id')::bigint as id, (e->>'cantidad')::integer as cantidad, (e->>'precio')::numeric as precio,
                 extract(epoch from (e->>'publicado_en')::timestamptz) as hora
            from jsonb_array_elements(coalesce(p_lotes, '[]'::jsonb)) e) x;
  -- Las que no traen hora, al final: primero eligen lote las que si.
  select array_agg(x.id order by x.hora nulls last, x.id), array_agg(x.precio order by x.hora nulls last, x.id),
         array_agg(x.hora order by x.hora nulls last, x.id), count(*)
    into o_id, o_precio, o_hora, n_o
    from (select (e->>'offer_id')::bigint as id, (e->>'precio')::numeric as precio,
                 extract(epoch from (e->>'publicado_en')::timestamptz) as hora
            from jsonb_array_elements(coalesce(p_ofertas, '[]'::jsonb)) e) x;
  o_lote := array_fill(0, array[greatest(n_o, 1)]);

  for v_paso in 1..3 loop
    for i in 1..n_o loop
      continue when o_lote[i] > 0;
      v_mejor := null; v_menor := null;
      for j in 1..n_l loop
        continue when l_queda[j] = 0 or (v_paso < 3 and l_precio[j] is distinct from o_precio[i]);
        continue when v_paso = 3 and (o_hora[i] is null or l_hora[j] is null);
        -- Un lote sin fecha es el ultimo que se elige.
        v_dif := case when o_hora[i] is null then 0 when l_hora[j] is null then 1e12 else abs(l_hora[j] - o_hora[i]) end;
        continue when v_paso <> 2 and v_dif > c_margen;
        if v_menor is null or v_dif < v_menor then v_mejor := j; v_menor := v_dif; end if;
      end loop;
      if v_mejor is not null then
        o_lote[i] := v_mejor;
        l_queda[v_mejor] := l_queda[v_mejor] - 1;
        if v_paso = 1 then v_iguales := v_iguales + 1; end if;
      end if;
    end loop;
  end loop;

  -- 4. Las dos listas en el mismo orden, desde la punta que no debe sobrar.
  v_sobran := (select count(*) from unnest(o_lote) with ordinality u(l, n) where u.l = 0 and u.n <= n_o);
  v_resta := (select coalesce(sum(q), 0) from unnest(l_queda) q);
  if v_sobran > 0 and v_resta > 0 then
    if v_resta >= v_sobran then
      j := n_l;
      for i in reverse n_o..1 loop
        continue when o_lote[i] > 0;
        while j >= 1 and l_queda[j] = 0 loop j := j - 1; end loop;
        exit when j < 1;
        o_lote[i] := j; l_queda[j] := l_queda[j] - 1;
      end loop;
    else
      j := 1;
      for i in 1..n_o loop
        continue when o_lote[i] > 0;
        while j <= n_l and l_queda[j] = 0 loop j := j + 1; end loop;
        exit when j > n_l;
        o_lote[i] := j; l_queda[j] := l_queda[j] - 1;
      end loop;
    end if;
  end if;

  -- Los cambios, juntando las unidades del mismo lote que van al mismo precio y a la misma hora.
  for i in 1..n_o loop
    j := o_lote[i];
    continue when j = 0;
    v_que := case when l_precio[j] is distinct from o_precio[i] then 'precio' else '' end;
    if o_hora[i] is not null and (l_hora[j] is null or abs(l_hora[j] - o_hora[i]) > c_margen) then
      v_que := case when v_que = '' then 'hora' else 'precio_y_hora' end;
    end if;
    continue when v_que = '';
    v_encontrado := false;
    for k in 0..jsonb_array_length(v_grupos) - 1 loop
      g := v_grupos->k;
      if (g->>'lote_id')::bigint = l_id[j] and (g->>'precio')::numeric = o_precio[i]
         and (((g->>'hora') is null and o_hora[i] is null) or abs((g->>'hora')::numeric - o_hora[i]) <= c_margen) then
        v_grupos := jsonb_set(v_grupos, array[k::text, 'cantidad'], to_jsonb((g->>'cantidad')::integer + 1));
        v_encontrado := true;
        exit;
      end if;
    end loop;
    if not v_encontrado then
      v_grupos := v_grupos || jsonb_build_object('lote_id', l_id[j], 'cantidad', 1, 'que', v_que, 'precio', o_precio[i], 'hora', o_hora[i],
                                                 'publicado_en', to_timestamp(o_hora[i]));
    end if;
  end loop;

  return jsonb_build_object(
    'iguales', v_iguales,
    'cambios', (select coalesce(jsonb_agg(e - 'hora' order by n), '[]'::jsonb) from jsonb_array_elements(v_grupos) with ordinality t(e, n)),
    'ofertas', (select coalesce(jsonb_agg(jsonb_build_object('offer_id', o_id[n], 'precio', o_precio[n], 'publicado_en', to_timestamp(o_hora[n])) order by n), '[]'::jsonb)
                  from generate_series(1, n_o) n where o_lote[n] = 0),
    'lotes', (select coalesce(jsonb_agg(jsonb_build_object('lote_id', l_id[n], 'cantidad', l_queda[n]) order by n), '[]'::jsonb)
                from generate_series(1, n_l) n where l_queda[n] > 0));
end;
$$;

-- ─── 4. Que lotes de la mano saldrian a la venta ─────────────────────────────
-- Pura. Reparte ofertas (de la mas antigua a la mas nueva) entre los lotes en la mano, en el
-- orden en que llegan (el FIFO de publicar): [{ lote_id, cantidad, precio, publicado_en }].

create or replace function public._repartir_ofertas(p_lotes jsonb, p_ofertas jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_res jsonb := '[]'::jsonb;
  v_lote integer := 0;
  v_queda integer := (p_lotes->0->>'cantidad')::integer;
  v_id jsonb;
  v_ult integer;
  o jsonb;
begin
  for o in select e from jsonb_array_elements(coalesce(p_ofertas, '[]'::jsonb)) e
            order by (e->>'publicado_en')::timestamptz asc nulls first, (e->>'offer_id')::bigint loop
    while v_queda = 0 loop
      v_lote := v_lote + 1;
      v_queda := (p_lotes->v_lote->>'cantidad')::integer;
    end loop;
    exit when v_queda is null;
    v_id := p_lotes->v_lote->'lote_id';
    v_queda := v_queda - 1;
    v_ult := jsonb_array_length(v_res) - 1;
    if v_ult >= 0 and v_res->v_ult->'lote_id' = v_id and v_res->v_ult->'precio' = o->'precio'
       and coalesce(abs(extract(epoch from (v_res->v_ult->>'publicado_en')::timestamptz - (o->>'publicado_en')::timestamptz)) <= 300,
                    (v_res->v_ult->>'publicado_en') is null and (o->>'publicado_en') is null) then
      v_res := jsonb_set(v_res, array[v_ult::text, 'cantidad'], to_jsonb((v_res->v_ult->>'cantidad')::integer + 1));
    else
      v_res := v_res || jsonb_build_object('lote_id', v_id, 'cantidad', 1, 'precio', o->'precio', 'publicado_en', o->'publicado_en');
    end if;
  end loop;
  return v_res;
end;
$$;

-- ─── 5. Comparar la foto del Mercadillo con la app ───────────────────────────
-- Uso interno, en vivo: la ultima foto de cada cosa contra los lotes de ahora. NULL si ese
-- keko no tiene foto del Mercadillo. `resumen` cuenta UNIDADES: cada oferta cae en cuadran,
-- precio_distinto, sin_publicar, sin_registrar, dudosos o vencidas (caduco despues de la foto);
-- volvieron y sin_oferta son unidades que la app tiene publicadas y ya no estan a la venta.

create or replace function public._comparar_mercadillo(p_propietario uuid, p_keko text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m public.mercadillo_habbo%rowtype;
  v_inv public.inventario_habbo%rowtype;
  v_corte timestamptz;
  g record;
  v_casa jsonb;
  v_sueltas jsonb;
  v_dm integer; v_dv integer;
  v_publicar integer; v_volver integer; v_registrar integer; v_ofrecer integer;
  v_cambian integer; v_caducadas integer;
  v_freno text;
  v_base jsonb;
  v_filas jsonb := '[]'::jsonb;
  v_cuadran integer := 0; v_precio integer := 0; v_vencidas integer := 0; v_dudosos integer := 0;
  v_sinpub integer := 0; v_vuelven integer := 0; v_sinof integer := 0; v_sinreg integer := 0; v_auto integer := 0;
  v_sin_sprite integer;
begin
  select * into m from public.mercadillo_habbo x where x.propietario = p_propietario and lower(x.keko) = lower(p_keko)
   order by x.recibido_en desc limit 1;
  if not found then return null; end if;
  select * into v_inv from public.inventario_habbo x where x.propietario = p_propietario and lower(x.keko) = lower(p_keko)
   order by x.recibido_en desc limit 1;
  -- Lo que se movio despues de cualquiera de las dos fotos no lo puede juzgar ninguna.
  v_corte := least(m.leida_en, v_inv.recibido_en);

  for g in
    with leidas as (
      select (x->>'offer_id')::bigint as offer_id, (x->>'sprite_id')::integer as sprite_id,
             coalesce(x->>'tipo', public._tipo_de_oferta(p_propietario, p_keko, (x->>'sprite_id')::integer, (x->>'numero_ltd')::integer)) as tipo,
             (x->>'precio_lista')::numeric as precio, (x->>'caduca_en')::timestamptz as caduca, (x->>'numero_ltd')::integer as ltd
        from jsonb_array_elements(m.ofertas) x
    ),
    lotes as (
      select f.sprite_id, f.tipo, c.id, c.furni_id, c.estado, c.cantidad, c.numero_ltd, c.fecha_compra, c.precio_lista,
             coalesce(c.moneda_lista, 'creditos') as moneda, c.publicado_en, c.publicado_por, c.actualizado_en
        from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
       where c.propietario = p_propietario and c.estado in ('comprado', 'publicado') and lower(c.keko) = lower(p_keko)
         and f.sprite_id is not null
    ),
    -- Un numero de LTD solo es un grupo aparte si la app lo tiene en ese keko; si no, su
    -- unidad cuenta con las que no llevan numero (en la app puede faltar el numero).
    numeros as (select distinct sprite_id, tipo, numero_ltd as ltd from lotes where numero_ltd is not null),
    ofertas as (
      select o.offer_id, o.sprite_id, o.tipo, o.precio, o.caduca, n.ltd, o.ltd as ltd_habbo, o.caduca <= now() as vencida
        from leidas o left join numeros n on n.sprite_id = o.sprite_id and n.tipo = o.tipo and n.ltd = o.ltd
    ),
    mano as (
      select (x->>'sprite_id')::integer as sprite_id, x->>'tipo' as tipo, (x->>'cantidad')::integer as cantidad,
             coalesce((select array_agg(v::integer) from jsonb_array_elements_text(coalesce(x->'ltds', '[]'::jsonb)) v), '{}'::integer[]) as ltds
        from jsonb_array_elements(coalesce(v_inv.furnis, '[]'::jsonb)) x
    ),
    -- Las cuentas de cada grupo (furni y numero). Sin tipo o sin numero: '' y 0 para unirlas.
    a_venta as (
      select o.sprite_id, coalesce(o.tipo, '') as t, coalesce(o.ltd, 0) as n,
             (count(*) filter (where o.vencida is not true))::integer as unidades,
             (count(*) filter (where o.vencida))::integer as vencidas,
             -- Un LTD que en Habbo tiene numero y en la app no.
             bool_or(o.ltd_habbo is not null and o.ltd is null) as sin_numero,
             jsonb_agg(jsonb_build_object('offer_id', o.offer_id, 'precio', o.precio, 'publicado_en', o.caduca - public.caducidad_mercadillo(),
                                          'numero_ltd', o.ltd_habbo)) filter (where o.vencida is not true) as ofertas
        from ofertas o group by 1, 2, 3
    ),
    publicados as (
      select l.sprite_id, l.tipo as t, coalesce(l.numero_ltd, 0) as n, sum(l.cantidad)::integer as unidades,
             jsonb_agg(jsonb_build_object('lote_id', l.id, 'cantidad', l.cantidad, 'precio', case when l.moneda = 'creditos' then l.precio_lista end,
                                          'precio_lista', l.precio_lista, 'moneda_lista', l.moneda, 'publicado_en', l.publicado_en,
                                          'publicado_por', l.publicado_por, 'caducada', public.oferta_caducada(l.publicado_en))
                       order by l.publicado_en nulls first, l.id) as lotes
        from lotes l where l.estado = 'publicado' group by 1, 2, 3
    ),
    comprados as (
      select l.sprite_id, l.tipo as t, coalesce(l.numero_ltd, 0) as n, sum(l.cantidad)::integer as unidades,
             jsonb_agg(jsonb_build_object('lote_id', l.id, 'cantidad', l.cantidad) order by l.fecha_compra nulls first, l.id) as lotes
        from lotes l where l.estado = 'comprado' group by 1, 2, 3
    ),
    con_numero as (
      select h.sprite_id, h.tipo, count(*)::integer as unidades
        from mano h join numeros n on n.sprite_id = h.sprite_id and n.tipo = h.tipo and n.ltd = any(h.ltds) group by 1, 2
    ),
    nombres as (
      select distinct on (f.sprite_id, f.tipo) f.sprite_id, f.tipo, f.id, f.nombre
        from public.furnis f where f.propietario = p_propietario and f.sprite_id is not null order by f.sprite_id, f.tipo, f.id
    ),
    movidos as (
      select l.sprite_id, l.tipo from lotes l where l.actualizado_en > v_corte group by 1, 2
    ),
    con_evento as (
      select distinct e.sprite_id from public.eventos_sniper e left join public.tokens_sniper k on k.id = e.token_id
       where e.propietario = p_propietario and e.recibido_en > v_corte and lower(coalesce(e.datos->>'keko', k.keko, p_keko)) = lower(p_keko)
    ),
    grupos as (select sprite_id, t, n from a_venta union select sprite_id, t, n from publicados)
    select k.sprite_id, nullif(k.t, '') as tipo, nullif(k.n, 0) as ltd, f.id as furni_id, f.nombre,
           -- Habbo en la mano: la unidad con ese numero, o las que no van en ningun grupo con numero.
           case when h.sprite_id is null then 0 when k.n > 0 then (k.n = any(h.ltds))::integer else h.cantidad - coalesce(cn.unidades, 0) end as habbo_mano,
           coalesce(c.unidades, 0) as app_mano, coalesce(p.unidades, 0) as app_venta,
           coalesce(v.unidades, 0) as habbo_venta, coalesce(v.vencidas, 0) as vencidas, coalesce(v.sin_numero, false) as sin_numero,
           v.ofertas, p.lotes as en_venta, c.lotes as en_mano,
           (mv.sprite_id is not null or ev.sprite_id is not null) as posterior
      from grupos k
      left join a_venta v    on v.sprite_id = k.sprite_id and v.t = k.t and v.n = k.n
      left join publicados p on p.sprite_id = k.sprite_id and p.t = k.t and p.n = k.n
      left join comprados c  on c.sprite_id = k.sprite_id and c.t = k.t and c.n = k.n
      left join mano h       on h.sprite_id = k.sprite_id and h.tipo = k.t
      left join con_numero cn on cn.sprite_id = k.sprite_id and cn.tipo = k.t
      left join nombres f    on f.sprite_id = k.sprite_id and f.tipo = k.t
      left join movidos mv   on mv.sprite_id = k.sprite_id and mv.tipo = k.t
      left join con_evento ev on ev.sprite_id = k.sprite_id
     order by k.t, k.sprite_id, k.n
  loop
    v_vencidas := v_vencidas + g.vencidas;
    if g.tipo = 'dudoso' then
      if g.habbo_venta > 0 then
        v_dudosos := v_dudosos + g.habbo_venta;
        v_filas := v_filas || jsonb_build_object('sprite_id', g.sprite_id, 'tipo', null, 'furni_id', null, 'nombre', null, 'numero_ltd', null,
          'caso', 'dudoso', 'unidades', g.habbo_venta, 'automatico', false, 'freno', 'solo_aviso', 'ofertas', g.ofertas);
      end if;
      continue;
    end if;

    v_dm := g.habbo_mano - g.app_mano;
    v_dv := g.habbo_venta - g.app_venta;
    v_publicar  := greatest(0, least(v_dv, -v_dm));
    v_registrar := greatest(0, v_dv) - v_publicar;
    v_volver    := greatest(0, least(-v_dv, v_dm));
    v_ofrecer   := greatest(0, -v_dv) - v_volver;
    v_casa := public._casar_ofertas(g.en_venta, g.ofertas);
    v_cambian := (select coalesce(sum((e->>'cantidad')::integer), 0) from jsonb_array_elements(v_casa->'cambios') e);
    v_cuadran := v_cuadran + (v_casa->>'iguales')::integer;
    -- Lo primero que impide corregirlo solo (null: nada).
    v_freno := case when m.errores > 0 then 'foto_incompleta'
                    when v_dm + v_dv <> 0 then 'no_cuadra'
                    when g.posterior then 'evento_posterior'
                    when g.sin_numero then 'ltd_sin_numero' end;
    v_base := jsonb_build_object('sprite_id', g.sprite_id, 'tipo', g.tipo, 'furni_id', g.furni_id, 'nombre', g.nombre, 'numero_ltd', g.ltd,
      'habbo', jsonb_build_object('mano', g.habbo_mano, 'venta', g.habbo_venta),
      'app', jsonb_build_object('mano', g.app_mano, 'venta', g.app_venta));

    if v_cambian > 0 then
      v_precio := v_precio + v_cambian;
      if v_freno is null then v_auto := v_auto + v_cambian; end if;
      v_filas := v_filas || (v_base || jsonb_build_object('caso', 'precio_distinto', 'unidades', v_cambian, 'automatico', v_freno is null, 'freno', v_freno,
        'correccion', (select jsonb_agg(e || (select jsonb_build_object('precio_antes', l->'precio_lista', 'moneda_antes', l->'moneda_lista',
                                                                        'publicado_antes', l->'publicado_en', 'publicado_por', l->'publicado_por')
                                                from jsonb_array_elements(g.en_venta) l where l->'lote_id' = e->'lote_id'))
                         from jsonb_array_elements(v_casa->'cambios') e)));
    end if;

    -- Las ofertas que sobran: las mas nuevas son las que faltan en la mano; el resto, sin registrar.
    if v_dv > 0 then
      v_sueltas := (select jsonb_agg(e order by n) from jsonb_array_elements(v_casa->'ofertas') with ordinality t(e, n) where n > v_registrar);
      if v_publicar > 0 then
        v_sinpub := v_sinpub + v_publicar;
        if v_freno is null then v_auto := v_auto + v_publicar; end if;
        v_filas := v_filas || (v_base || jsonb_build_object('caso', 'sin_publicar', 'unidades', v_publicar, 'automatico', v_freno is null, 'freno', v_freno,
          'ofertas', v_sueltas, 'correccion', public._repartir_ofertas(g.en_mano, v_sueltas)));
      end if;
      if v_registrar > 0 then
        v_sinreg := v_sinreg + v_registrar;
        v_filas := v_filas || (v_base || jsonb_build_object('caso', 'sin_registrar', 'unidades', v_registrar, 'automatico', false, 'freno', 'solo_aviso',
          'ofertas', (select jsonb_agg(e order by n) from jsonb_array_elements(v_casa->'ofertas') with ordinality t(e, n) where n <= v_registrar),
          -- Lo que la app tiene de ese furni sin keko: puede ser eso.
          'sin_keko', (select coalesce(sum(c.cantidad), 0) from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
                        where c.propietario = p_propietario and c.keko is null and c.estado in ('comprado', 'publicado')
                          and f.sprite_id = g.sprite_id and f.tipo = g.tipo)));
      end if;
    end if;

    -- Los lotes que ya no estan a la venta. Lo caducado es lo primero que vuelve a la mano.
    if v_dv < 0 then
      v_caducadas := (select coalesce(sum((e->>'cantidad')::integer), 0) from jsonb_array_elements(v_casa->'lotes') e
                       join jsonb_array_elements(g.en_venta) l on l->'lote_id' = e->'lote_id' where (l->>'caducada')::boolean);
      v_base := v_base || jsonb_build_object('automatico', false, 'freno', 'solo_aviso', 'lotes', v_casa->'lotes');
      if v_volver > 0 then
        v_vuelven := v_vuelven + v_volver;
        v_filas := v_filas || (v_base || jsonb_build_object('caso', 'volvieron', 'unidades', v_volver, 'caducadas', least(v_caducadas, v_volver)));
      end if;
      if v_ofrecer > 0 then
        v_sinof := v_sinof + v_ofrecer;
        v_filas := v_filas || (v_base || jsonb_build_object('caso', 'sin_oferta', 'unidades', v_ofrecer, 'caducadas', greatest(v_caducadas - v_volver, 0)));
      end if;
    end if;
  end loop;

  select coalesce(sum(c.cantidad), 0) into v_sin_sprite
    from public.compras c join public.furnis f on f.id = c.furni_id and f.propietario = c.propietario
   where c.propietario = p_propietario and c.estado = 'publicado' and lower(c.keko) = lower(p_keko) and f.sprite_id is null;

  return jsonb_build_object(
    'keko', m.keko, 'leida_en', m.leida_en, 'recibido_en', m.recibido_en, 'inventario_en', v_inv.recibido_en, 'errores', m.errores,
    'resumen', jsonb_build_object('cuadran', v_cuadran, 'sin_publicar', v_sinpub, 'precio_distinto', v_precio, 'volvieron', v_vuelven,
                                  'sin_oferta', v_sinof, 'sin_registrar', v_sinreg, 'dudosos', v_dudosos, 'vencidas', v_vencidas,
                                  'automaticas', v_auto, 'publicadas_sin_sprite', v_sin_sprite),
    'furnis', v_filas);
end;
$$;

-- ─── 6. La bitacora de diferencias ───────────────────────────────────────────
-- Uso interno. Una fila abierta por furni, numero y caso mientras las fotos la sigan viendo.
-- `p_nueva`: la foto es una lectura nueva (reenviar la misma no cuenta otra vez).

create or replace function public._anotar_diferencias_mercadillo(p_propietario uuid, p_keko text, p_comparacion jsonb, p_nueva boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.mercadillo_diferencias d set resuelta_en = now()
   where d.propietario = p_propietario and lower(d.keko) = lower(p_keko) and d.resuelta_en is null
     and not exists (select 1 from jsonb_array_elements(p_comparacion->'furnis') f
                      where (f->>'sprite_id')::integer = d.sprite_id and (f->>'tipo') is not distinct from d.tipo
                        and (f->>'numero_ltd')::integer is not distinct from d.numero_ltd and f->>'caso' = d.caso);

  insert into public.mercadillo_diferencias as d
    (propietario, keko, sprite_id, tipo, numero_ltd, caso, unidades, automatico, detalle, habria_corregido_en, correccion, habria_leida_en, habria_inventario_en)
  select p_propietario, p_keko, (f->>'sprite_id')::integer, f->>'tipo', (f->>'numero_ltd')::integer, f->>'caso', (f->>'unidades')::integer,
         (f->>'automatico')::boolean, f, case when (f->>'automatico')::boolean then now() end,
         case when (f->>'automatico')::boolean then f->'correccion' end,
         case when (f->>'automatico')::boolean then (p_comparacion->>'leida_en')::timestamptz end,
         case when (f->>'automatico')::boolean then (p_comparacion->>'inventario_en')::timestamptz end
    from jsonb_array_elements(p_comparacion->'furnis') f
  on conflict (propietario, lower(keko), sprite_id, coalesce(tipo, ''), coalesce(numero_ltd, 0), caso) where resuelta_en is null
  do update set unidades = excluded.unidades, automatico = excluded.automatico, detalle = excluded.detalle, ultima_vez = now(),
                veces = d.veces + case when p_nueva then 1 else 0 end,
                -- La primera vez que la habria corregido, entera: no se pisa.
                habria_corregido_en = coalesce(d.habria_corregido_en, excluded.habria_corregido_en),
                correccion = coalesce(d.correccion, excluded.correccion),
                habria_leida_en = coalesce(d.habria_leida_en, excluded.habria_leida_en),
                habria_inventario_en = coalesce(d.habria_inventario_en, excluded.habria_inventario_en);

  delete from public.mercadillo_diferencias d
   where d.propietario = p_propietario and d.resuelta_en < now() - interval '60 days';
end;
$$;

-- ─── 7. La foto que envia el Sniper ──────────────────────────────────────────
-- Con la clave anon y el token, como auditar_inventario. 200 siempre que se entienda: si no
-- se guarda, `guardada: false` y la causa (no es un error; vale la siguiente foto).

create or replace function public.auditar_mercadillo(token_sniper text, keko text, hotel text, leida_en bigint, ofertas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tokens_sniper%rowtype;
  v_keko text := nullif(trim(coalesce(keko, '')), '');
  v_leida timestamptz;
  v_antes timestamptz;
  v_antes_bot bigint;
  v_reenvio boolean;
  v_causa text;
  v_ofertas jsonb;
  v_errores jsonb;
  v_comparacion jsonb;
begin
  t := public._token_sniper_valido(token_sniper);
  if lower(trim(coalesce(hotel, ''))) not in ('es', 'habbo.es', 'www.habbo.es', 'game-es.habbo.com') then
    raise exception using errcode = 'PT400',
      message = format('Hotel "%s" no admitido. Solo se acepta el Mercadillo de Habbo.es (Habbo Origins y otros hoteles quedan fuera).', coalesce(hotel, ''));
  end if;
  if v_keko is null or length(v_keko) > 60 then
    raise exception using errcode = 'PT400', message = 'Falta "keko": el nombre del keko de estas ofertas (hasta 60 caracteres).';
  end if;
  if leida_en is null or leida_en not between 1577836800000 and 4102444800000 then
    raise exception using errcode = 'PT400', message = 'Falta "leida_en": cuando se leyeron las ofertas, en milisegundos UTC (13 cifras).';
  end if;
  if ofertas is null or jsonb_typeof(ofertas) <> 'array' then
    raise exception using errcode = 'PT400', message = '"ofertas" debe ser una lista (vacia si no hay nada a la venta).';
  end if;
  if jsonb_array_length(ofertas) > 5000 then
    raise exception using errcode = 'PT400', message = 'Maximo 5000 ofertas por foto.';
  end if;
  update public.tokens_sniper set ultimo_uso = now() where id = t.id;
  select x.leida_en, x.leida_bot into v_antes, v_antes_bot from public.mercadillo_habbo x
   where x.propietario = t.propietario and lower(x.keko) = lower(v_keko) order by x.leida_en desc limit 1;
  -- Un reloj adelantado no puede hacer la foto mas nueva que su llegada. Y un reenvio de la misma
  -- lectura conserva la hora que se le dio la primera vez: si no, con ese reloj pasaria por nueva
  -- y taparia lo que se movio despues de leerla.
  v_reenvio := coalesce(v_antes_bot = leida_en, false);
  v_leida := case when v_reenvio then v_antes else least(to_timestamp(leida_en / 1000.0), now()) end;
  v_causa := case
    when t.keko is null or not exists (select 1 from public.inventario_habbo i where i.propietario = t.propietario and lower(i.keko) = lower(t.keko)) then 'sin_inventario'
    when lower(t.keko) <> lower(v_keko) then 'otro_keko'
    when v_antes > v_leida then 'atrasada' end;
  if v_causa is not null then
    return jsonb_build_object('guardada', false, 'causa', v_causa, 'keko', v_keko, 'recibidas', jsonb_array_length(ofertas),
                              'errores', '[]'::jsonb, 'cambios', '[]'::jsonb, 'resumen', null);
  end if;

  with leidos as (
    select a.ord - 1 as indice, case when jsonb_typeof(a.x) = 'object' then a.x end as o
      from jsonb_array_elements(ofertas) with ordinality as a(x, ord)
  ),
  campos as (
    select l.indice, l.o,
           case when (l.o->>'offer_id') ~ '^\s*[0-9]{1,18}\s*$' then trim(l.o->>'offer_id')::bigint end as offer_id,
           case when (l.o->>'sprite_id') ~ '^\s*[0-9]{1,9}\s*$' then trim(l.o->>'sprite_id')::integer end as sprite_id,
           case when (l.o->>'precio_lista') ~ '^\s*[0-9]{1,9}\s*$' then trim(l.o->>'precio_lista')::integer end as precio,
           nullif(lower(trim(coalesce(l.o->>'tipo', ''))), '') as tipo,
           nullif(trim(coalesce(l.o->>'numero_ltd', '')), '') as ltd,
           nullif(trim(coalesce(l.o->>'caduca_en', '')), '') as caduca,
           case when l.o is not null then public._instante_evento(l.o, 'caduca_en') end as caduca_en
      from leidos l
  ),
  revisados as (
    select c.*, row_number() over (partition by c.offer_id order by c.indice) as vez,
           case when c.o is null then 'Cada oferta debe ser un objeto.'
                when c.offer_id is null then 'Falta offer_id (entero).'
                when c.sprite_id is null then 'Falta sprite_id (entero).'
                when coalesce(c.precio, 0) < 1 then 'precio_lista debe ser un entero mayor o igual a 1.'
                when c.tipo is not null and c.tipo not in ('suelo', 'floor', 's', 'pared', 'wall', 'i') then 'tipo debe ser suelo, pared o null.'
                when c.ltd is not null and c.ltd !~ '^#?0*[1-9][0-9]{0,8}$' then 'numero_ltd debe ser un entero mayor a 0, o null.'
                when c.caduca is not null and c.caduca_en is null then 'caduca_en debe ser milisegundos UTC (13 cifras), o null.' end as error
      from campos c
  ),
  finales as (
    select r.*, coalesce(r.error, case when r.vez > 1 then format('La oferta %s viene repetida.', r.offer_id) end) as fallo from revisados r
  )
  select coalesce(jsonb_agg(jsonb_build_object('offer_id', f.offer_id, 'sprite_id', f.sprite_id,
                    'tipo', case when f.tipo in ('pared', 'wall', 'i') then 'pared' when f.tipo is not null then 'suelo' end,
                    'precio_lista', f.precio, 'caduca_en', f.caduca_en, 'numero_ltd', ltrim(f.ltd, '#')::integer)
                    || case when (f.o->>'tirada_ltd') ~ '^[0-9]{1,9}$' then jsonb_build_object('tirada_ltd', (f.o->>'tirada_ltd')::integer) else '{}'::jsonb end
                    || case when nullif(trim(coalesce(f.o->>'variante', '')), '') is not null then jsonb_build_object('variante', left(trim(f.o->>'variante'), 20)) else '{}'::jsonb end
                    order by f.offer_id) filter (where f.fallo is null), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('indice', f.indice, 'error', f.fallo) order by f.indice) filter (where f.fallo is not null), '[]'::jsonb)
    into v_ofertas, v_errores
    from finales f;

  insert into public.mercadillo_habbo (propietario, keko, token_id, leida_en, leida_bot, recibido_en, errores, ofertas)
  values (t.propietario, t.keko, t.id, v_leida, leida_en, now(), jsonb_array_length(v_errores), v_ofertas)
  on conflict on constraint mercadillo_habbo_pkey do update
    set token_id = excluded.token_id, leida_en = excluded.leida_en, leida_bot = excluded.leida_bot, recibido_en = excluded.recibido_en,
        errores = excluded.errores, ofertas = excluded.ofertas;

  v_comparacion := public._comparar_mercadillo(t.propietario, t.keko);
  perform public._anotar_diferencias_mercadillo(t.propietario, t.keko, v_comparacion, not v_reenvio);
  -- `cambios`: lo que la app corrigio sola. En observacion, nunca nada.
  return jsonb_build_object('guardada', true, 'keko', t.keko, 'recibidas', jsonb_array_length(ofertas), 'errores', v_errores,
                            'cambios', '[]'::jsonb, 'resumen', v_comparacion->'resumen');
end;
$$;

-- ─── 8. Para la app ──────────────────────────────────────────────────────────

create or replace function public.auditoria_mercadillo(p_keko text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_keko text := nullif(trim(coalesce(p_keko, '')), '');
  v_kekos jsonb;
  v_res jsonb;
begin
  if v_uid is null then raise exception using errcode = 'PT401', message = 'Inicia sesión para ver la auditoría del Mercadillo.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('keko', m.keko, 'leida_en', m.leida_en, 'recibido_en', m.recibido_en) order by m.recibido_en desc), '[]'::jsonb)
    into v_kekos from public.mercadillo_habbo m where m.propietario = v_uid;
  if v_keko is null then v_keko := v_kekos->0->>'keko'; end if;
  if v_keko is null then return jsonb_build_object('keko', null, 'kekos', v_kekos); end if;
  v_res := public._comparar_mercadillo(v_uid, v_keko);
  if v_res is null then
    raise exception using errcode = 'PT404', message = format('Todavía no llegó el Mercadillo del keko %s.', v_keko);
  end if;
  return v_res || jsonb_build_object('kekos', v_kekos);
end;
$$;

-- ─── 9. Eliminar tokens, con la limpieza profunda de estas tablas ────────────
-- La de 20261015000000, y ademas borra la foto y las diferencias del Mercadillo del keko.

create or replace function public.eliminar_tokens_sniper(p_ids bigint[], p_limpieza boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ids bigint[];
  v_kekos text[] := '{}';
  v_bajos text[] := '{}';
  v_bloqueo record;
  v_vista jsonb := null;
  v_tokens integer;
  v_lotes integer := 0;
  v_eventos integer := 0;
begin
  v_ids := public._tokens_revocados(v_uid, p_ids);
  -- Los tokens a eliminar quedan bloqueados hasta el final.
  perform 1 from public.tokens_sniper where propietario = v_uid and id = any(v_ids) for update;

  if coalesce(p_limpieza, false) then
    v_kekos := array(select distinct on (lower(keko)) keko from public.tokens_sniper
                      where propietario = v_uid and id = any(v_ids) and keko is not null order by lower(keko), keko);
    v_bajos := array(select lower(k) from unnest(v_kekos) k);
    -- REGLA DE SEGURIDAD: con un token activo en alguno de esos kekos, no se borra nada.
    -- Se bloquean tambien los tokens de esos kekos: nadie los reactiva mientras tanto.
    perform 1 from public.tokens_sniper
      where propietario = v_uid and lower(keko) = any(v_bajos) for update;
    select k.keko, string_agg(t.nombre, '», «' order by t.nombre) as activos into v_bloqueo
      from unnest(v_kekos) as k(keko)
      join public.tokens_sniper t on t.propietario = v_uid and lower(t.keko) = lower(k.keko) and not t.revocado
     group by k.keko order by k.keko limit 1;
    if found then
      raise exception using errcode = 'PT409', message = format(
        'No se borran los datos de «%s»: el token activo «%s» lo sigue gestionando. Revócalo primero o usa el borrado simple.',
        v_bloqueo.keko, v_bloqueo.activos);
    end if;

    v_vista := public._limpieza_tokens(v_uid, v_ids);
    delete from public.eventos_sniper where propietario = v_uid and token_id = any(v_ids);
    get diagnostics v_eventos = row_count;
    delete from public.compras where propietario = v_uid and lower(keko) = any(v_bajos);
    get diagnostics v_lotes = row_count;
    delete from public.ventas_por_asignar where propietario = v_uid and lower(keko) = any(v_bajos);
    delete from public.inventario_habbo where propietario = v_uid and lower(keko) = any(v_bajos);
    delete from public.mercadillo_habbo where propietario = v_uid and lower(keko) = any(v_bajos);
    delete from public.mercadillo_diferencias where propietario = v_uid and lower(keko) = any(v_bajos);
    delete from public.exclusiones_auditoria where propietario = v_uid and lower(keko) = any(v_bajos);
    delete from public.kekos where propietario = v_uid and lower(nombre) = any(v_bajos);
    update public.tokens_sniper set keko = null
     where propietario = v_uid and not (id = any(v_ids)) and lower(keko) = any(v_bajos);
  end if;

  delete from public.tokens_sniper where propietario = v_uid and id = any(v_ids);
  get diagnostics v_tokens = row_count;
  return jsonb_build_object('borrados', v_tokens, 'limpieza', coalesce(p_limpieza, false), 'kekos', to_jsonb(v_kekos),
                            'lotes', v_lotes, 'eventos', v_eventos, 'detalle', v_vista);
end;
$$;

-- ─── 10. Permisos ────────────────────────────────────────────────────────────

revoke execute on function public._tipo_de_oferta(uuid, text, integer, integer) from public, anon, authenticated;
revoke execute on function public._casar_ofertas(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public._repartir_ofertas(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public._comparar_mercadillo(uuid, text) from public, anon, authenticated;
revoke execute on function public._anotar_diferencias_mercadillo(uuid, text, jsonb, boolean) from public, anon, authenticated;
revoke execute on function public.auditar_mercadillo(text, text, text, bigint, jsonb) from public;
grant execute on function public.auditar_mercadillo(text, text, text, bigint, jsonb) to anon, authenticated;
revoke execute on function public.auditoria_mercadillo(text) from public, anon;
grant execute on function public.auditoria_mercadillo(text) to authenticated;
revoke execute on function public.eliminar_tokens_sniper(bigint[], boolean) from public, anon;
grant execute on function public.eliminar_tokens_sniper(bigint[], boolean) to authenticated;
