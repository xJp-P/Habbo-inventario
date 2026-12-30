// public/js/vistas/Mercadillo.js — lo que tienes PUBLICADO en el mercadillo de Habbo.es.
//
// Solo aparecen furnis con unidades publicadas (por el Sniper o por ti). Lo que tienes en
// mano (Comprado), lo "por revisar" del Sniper y lo vendido viven en el Inventario.
//
// Igual que el Inventario (v1.6.0), en un bloque por keko (componentes/BloquesKeko.js):
// primero los kekos manuales, luego los de los Snipers (cada grupo del mas antiguo al mas
// nuevo) y al final lo publicado sin keko. Ningun bloque se pliega ni se recorta. Cada
// fila resume SOLO lo publicado de ese furni EN ESE KEKO: precio de lista, unidades, costo
// promedio y ganancia esperada neta, lote por lote con la comision del mercadillo
// (core/comision.js, resumenPublicado). "Vendido" y "Retirar" (este solo si hay algo
// publicado por ti) abren un modal que pregunta cuantas unidades y, si hay varios precios
// de lista, de cual; se aplican FIFO y solo en ese keko (migracion 20261014000000). Clic
// en la fila: detalle. Desde la v1.8.0, la cabecera de cada bloque es el encabezado C del
// Inventario: su dona y su barra reparten lo que te entraria entre los furnis del keko.
//
// Lo que vuelve del Mercadillo (v1.10.0): una oferta caduca a los 7 dias (core/caducidad.js).
// La columna «Caducidad» (pedido del dueño, 08-10-2026) dice cuanto le falta a la oferta del
// Sniper mas proxima a caducar, al minuto; lo que publicaste tu no lo sigue la app (guion).
// «Publicado por» suma la etiqueta ambar «N caducadas», y «Retirar» aparece tambien si hay
// algo del Sniper ya caducado (maqueta del 08-10-2026, decision 3).
//
// Furnis fantasma de antes de la 1.10.0 (v1.10.1): el aviso ambar de arriba lo arma app.js
// (props.avisoFantasmas) y «Publicado por» suma la etiqueta gris punteada «N fantasma» con los
// lotes que dice /api/fantasmas (props.fantasmaIds).
//
// Kekos manuales (v2.1.0, maqueta aprobada el 19-10-2026): las columnas en orden contable
// (Publicados · Costo prom. · Precio de lista · Ganancia esp. · % ROI · Publicado por ·
// Caducidad, pedido del dueño del 30-12-2026). % ROI = la ganancia esperada neta sobre lo que
// costo lo publicado, como el margen del Resumen (core/comision.js, roiPublicado). En un keko
// manual no hay Caducidad (la app no sigue sus ofertas) y su espacio lo toma «Publicado por»
// (decision 5A revisada): los numeros quedan alineados con los de los kekos con Sniper. Su
// precio se cambia con un clic (lapiz; props.onCambiarPrecio abre CambiarPrecioModal); en un keko
// con Sniper sigue el candado: el precio lo lleva el Sniper.

import { h, useState, useMemo, useEffect } from '../core/react.js';
import { fmtCr, fmtLg, fmtRoi } from '../core/format.js';
import { normalizar } from '../core/ui.js';
import { Ico } from '../componentes/iconos.js';
import { NombreFurni, EtiquetaCaducada, AYUDA_CADUCADA } from '../componentes/base.js';
import { caducidadDeFila, unidadesCaducadas, retirable, textoTiempo, pronto, vence, DIAS_CADUCIDAD } from '../core/caducidad.js';
import { BloqueKeko, IndiceKekos, KekosVacios, Columnas, anchoMinimo, useAlineado, nombreBloque } from '../componentes/BloquesKeko.js';
import { Barrera, Dibujar } from '../componentes/Barrera.js';
import { agruparPorKeko, ambitoDe, claveKeko, clavesSniper, enKekoManual } from '../core/kekos.js';
import { resumenPublicado, precioMinimoSinPerder, roiPublicado } from '../core/comision.js';
import { EtiquetaFantasma } from '../componentes/Fantasmas.js';
import { unidadesFantasma } from '../core/fantasmas.js';
import { composicionMercadillo } from '../core/grupos.js';

// Anchos de las columnas (null = Furni). Con sitio para todos, fijos: los bloques quedan
// alineados entre si (caben desde 1.167 px de contenido: una ventana de 1.470). En un keko
// manual no hay Caducidad: sus 124 px van a «Publicado por».
var ANCHOS = [null, 86, 93, 160, 100, 76, 120, 124, 188];
var ANCHOS_MANUAL = [null, 86, 93, 160, 100, 76, 244, 188];

function rangoLista(r) {
  return r.listaMin === r.listaMax ? fmtLg(r.listaMin) + ' c' : fmtLg(r.listaMin) + ' – ' + fmtLg(r.listaMax) + ' c';
}

function Dato(props) {
  return h('div', null, h('div', { className: 'dato-l' }, props.l), h('div', { className: 'dato-v ' + (props.c || '') }, props.v));
}

// Quien publico lo de este furni: el Sniper, tu (a mano) o ambos; cuantas caducaron y cuantas
// son fantasma (v1.10.1).
function PublicadoPor(props) {
  var r = props.r;
  return h('span', { style: { display: 'inline-flex', gap: 4, flexWrap: 'wrap' } },
    r.sniper ? h('span', { className: 'tag tag-morado', title: r.sniper + ' und publicadas por el Sniper' }, h(Ico, { name: 'radar', size: 11 }), 'Sniper') : null,
    r.manual ? h('span', { className: 'tag tag-azul', title: r.manual + ' und publicadas por ti' }, h(Ico, { name: 'store', size: 11 }), 'Tú') : null,
    props.caducadas ? h(EtiquetaCaducada, { n: props.caducadas }) : null,
    props.fantasmas ? h(EtiquetaFantasma, { n: props.fantasmas }) : null);
}

// El precio de lista de una fila. En un keko manual se cambia con un clic (lapiz; la celda se
// resalta al pasar el raton). En uno con Sniper, el candado: el precio lo lleva el Sniper.
export function PrecioLista(props) {
  if (props.manual) {
    return h('button', { type: 'button', className: 'precio-ed mono', title: 'Cambiar el precio de lista (en ' + props.keko.nombre + ' lo llevas tú)',
        onClick: function (e) { e.stopPropagation(); props.onCambiar(); } },
      h('span', { className: 'lapiz' }, h(Ico, { name: 'edit', size: 12, sw: 2.2 })), props.texto);
  }
  return h('span', { className: 'precio-fijo', title: props.keko && props.keko.origen === 'sniper'
      ? 'En ' + props.keko.nombre + ' el precio lo controla el Sniper: si lo cambias en Habbo (retirar y volver a publicar), el Sniper lo registra solo.'
      : props.keko && props.keko.origen === 'sin' ? 'Lo que está sin keko no cambia de precio aquí: el precio solo se cambia en un keko manual.' : undefined },
    h(Ico, { name: 'lock', size: 11, sw: 2.2 }), props.texto);
}

// «29 oct, 14:05» (el dia y la hora de tu reloj).
function diaHora(t) { return new Date(t).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }

// La columna «Caducidad»: cuanto le falta a la oferta del Sniper mas proxima a caducar. Lo
// que publicaste tu no lo sigue la app: guion.
function CeldaCaducidad(props) {
  var c = caducidadDeFila(props.lotes, props.ahora);
  if (!c.unidades) return h('span', { className: 'tenue', title: 'Lo publicaste tú: la app no sigue la caducidad de tus ofertas' }, '—');
  if (c.proxima) {
    var l = c.proxima.lote;
    return h('div', { title: 'La oferta del Sniper más próxima a caducar (lote Nº ' + l.id + ') vence el ' + diaHora(vence(l)) + '. Las ofertas duran ' + DIAS_CADUCIDAD + ' días.' },
      h('div', { className: 'caducidad' + (pronto(c.proxima.ms) ? ' pronto' : '') }, 'en ' + textoTiempo(c.proxima.ms)),
      h('div', { className: 'caducidad-sub' }, diaHora(vence(l))));
  }
  return h('div', { title: AYUDA_CADUCADA },
    h('div', { className: 'caducidad caduco' }, 'Caducada'),
    c.reciente ? h('div', { className: 'caducidad-sub' }, 'hace ' + textoTiempo(c.reciente.ms)) : null);
}

// Lo que dice la cabecera de un bloque (encabezado C, v1.8.0): la capsula «furnis · und ·
// ganancia esperada» y el globo con lo que te entraria por furni, el mismo `neto` del
// detalle de cada fila (core/grupos.js, composicionMercadillo).
function resumenBloque(filas) {
  var n = filas.length;
  return { n: n, nTexto: n === 1 ? 'furni' : 'furnis', und: filas.reduce(function (s, x) { return s + x.r.unidades; }, 0),
    dinero: { tipo: 'ganancia', valor: filas.reduce(function (s, x) { return s + x.r.ganancia; }, 0), texto: 'ganancia esperada', sufijo: 'esperada' } };
}
var TEXTOS_COMPOSICION = { titulo: 'Lo que te entraría, por furni',
  pie: 'Lo que te entraría tras la comisión si se vende todo lo publicado en este keko (el «neto» de cada fila).' };

export function MercadilloView(props) {
  var sQ = useState(''); var q = sQ[0]; var setQ = sQ[1];
  // La fila abierta: '<keko>:<furni>'. Desde el Resumen llega solo el furni (enfocar): se
  // abre en cada bloque donde este.
  var sA = useState(props.enfocar || null); var abierto = sA[0]; var setAbierto = sA[1];
  useEffect(function () { if (props.enfocar) setAbierto(props.enfocar); }, [props.enfocar]);
  var usaKekos = !!(props.kekos && props.kekos.disponible);
  // Los kekos de un Sniper (v2.1.0): los demas son manuales (sin caducidad, precio editable).
  // Sin la lista de kekos, ninguno es manual y todo se ve como antes.
  var sniper = clavesSniper(usaKekos ? props.kekos.kekos : null);
  function esManual(k) { return enKekoManual({ keko: k.nombre }, sniper); }
  var alineado = useAlineado(anchoMinimo(ANCHOS));
  // La hora con la que se dice cuanto le queda a cada oferta: al minuto.
  var sAhora = useState(Date.now); var ahora = sAhora[0]; var setAhora = sAhora[1];
  useEffect(function () {
    var t = setInterval(function () { setAhora(Date.now()); }, 60000);
    return function () { clearInterval(t); };
  }, []);

  // Un renglon por keko y furni con algo publicado, con el resumen de SOLO lo publicado
  // de ese furni en ese keko (y lo ya vendido alli, para el detalle).
  var filas = useMemo(function () {
    var grupos = {};
    var furniPorId = {};
    var posicion = {};
    props.furnis.forEach(function (f, i) { furniPorId[f.id] = f; posicion[f.id] = i; });
    (props.compras || []).forEach(function (l) {
      if ((l.estado !== 'publicado' && l.estado !== 'vendido') || !furniPorId[l.furni_id]) return;
      var clave = claveKeko(l.keko) + ':' + l.furni_id;
      var g = grupos[clave] = grupos[clave] || { clave: clave, keko: l.keko || null, f: furniPorId[l.furni_id], publicados: [], vendidos: [] };
      (l.estado === 'publicado' ? g.publicados : g.vendidos).push(l);
    });
    return Object.keys(grupos).map(function (c) { return grupos[c]; })
      .filter(function (g) { return g.publicados.length; })
      .map(function (g) { return Object.assign(g, { r: resumenPublicado(g.publicados) }); })
      .sort(function (a, b) { return posicion[a.f.id] - posicion[b.f.id]; });
  }, [props.furnis, props.compras]);

  var unidades = filas.reduce(function (s, x) { return s + x.r.unidades; }, 0);
  var furnis = Object.keys(filas.reduce(function (s, x) { s[x.f.id] = true; return s; }, {})).length;
  var visibles = filas.filter(function (x) { return !q || normalizar(x.f.nombre).indexOf(normalizar(q)) !== -1; });
  var agrupado = agruparPorKeko(visibles, usaKekos ? props.kekos.kekos : [], function (x) { return x.keko; });

  function filasDe(x, k, manual) {
    var f = x.f; var r = x.r;
    var abiertoEste = abierto === x.clave || abierto === f.id;
    var roi = roiPublicado(r);
    var minimo = precioMinimoSinPerder(r.costoPromedio);
    var realizada = x.vendidos.reduce(function (s, l) { return s + (l.ganancia_cr || 0); }, 0);
    var comisionPagada = x.vendidos.reduce(function (s, l) { return s + (l.comision_pagada_cr || 0) * l.cantidad; }, 0);
    var caducadas = unidadesCaducadas(x.publicados, ahora, sniper);
    var fantasmas = unidadesFantasma(x.publicados, props.fantasmaIds);
    var trs = [h('tr', { key: x.clave, className: 'fila' + (abiertoEste ? ' abierta' : ''), onClick: function () { setAbierto(abiertoEste ? null : x.clave); } },
      h('td', null, h(NombreFurni, { furni: f, ltds: r.ltds.slice().sort(function (a, b) { return a - b; }) })),
      h('td', { className: 'r mono' }, r.unidades),
      h('td', { className: 'r mono' }, r.costoPromedio === null ? '-' : fmtLg(r.costoPromedio)),
      h('td', { className: 'r mono' }, h(PrecioLista, { texto: rangoLista(r), keko: k, manual: manual, onCambiar: function () { props.onCambiarPrecio(f, k.nombre); } })),
      h('td', { className: 'r mono ' + (r.ganancia > 0 ? 'pos' : r.ganancia < 0 ? 'neg' : ''), title: r.comision ? 'Ya descuenta ' + fmtCr(r.comision) + ' c de comisión del mercadillo' : '' },
        (r.ganancia > 0 ? '+' : '') + fmtCr(r.ganancia)),
      h('td', { className: 'r mono ' + (roi > 0 ? 'pos' : roi < 0 ? 'neg' : ''), 'data-tip': roi === null ? 'No te costó nada: no hay con qué comparar la ganancia' : null }, fmtRoi(roi)),
      h('td', null, h(PublicadoPor, { r: r, caducadas: caducadas, fantasmas: fantasmas })),
      manual ? null : h('td', null, h(CeldaCaducidad, { lotes: x.publicados, ahora: ahora })),
      h('td', { className: 'r' },
        h('span', { style: { display: 'inline-flex', gap: 6 } },
          h('button', { className: 'btn btn-chico', title: 'Registrar la venta de unidades publicadas en este keko', onClick: function (e) { e.stopPropagation(); props.onVender(f, ambitoDe(k)); } }, h(Ico, { name: 'lock', size: 11 }), 'Vendido'),
          r.manual || x.publicados.some(function (l) { return retirable(l, ahora); }) ? h('button', { className: 'btn btn-chico', title: r.manual ? 'Quitaste del mercadillo lo que publicaste tú en este keko (o lo del Sniper ya caducado): vuelve a Comprado'
            : 'Su oferta caducó: ya no está a la venta. Vuelve a Comprado', onClick: function (e) { e.stopPropagation(); props.onRetirar(f, ambitoDe(k)); } }, h(Ico, { name: 'undo', size: 12 }), 'Retirar') : null)))];
    if (abiertoEste) {
      trs.push(h('tr', { key: x.clave + '-d' }, h('td', { colSpan: manual ? 8 : 9, className: 'detalle' },
        h('div', { className: 'detalle-grid' },
          h(Dato, { l: 'Unidades publicadas', v: r.unidades, c: 'morado' }),
          h(Dato, { l: 'Precio de lista', v: rangoLista(r), c: 'morado' }),
          h(Dato, { l: 'Costo promedio de lo publicado', v: fmtLg(r.costoPromedio) + ' c' }),
          h(Dato, { l: 'Invertido en lo publicado', v: fmtCr(r.costo) + ' c' }),
          h(Dato, { l: 'Te entraría al venderse (neto)', v: fmtCr(r.neto) + ' c' }),
          h(Dato, { l: 'Comisión del mercadillo', v: fmtCr(r.comision) + ' c' }),
          h(Dato, { l: 'Precio mínimo para no perder', v: minimo === null ? '-' : fmtCr(minimo) + ' c', c: r.listaMin !== null && minimo !== null && r.listaMin < minimo ? 'neg' : '' }),
          h(Dato, { l: 'Publicado por', v: (r.sniper ? 'Sniper: ' + r.sniper + ' und' : '') + (r.sniper && r.manual ? ' · ' : '') + (r.manual ? 'Tú: ' + r.manual + ' und' : '') }),
          comisionPagada > 0 ? h(Dato, { l: 'Comisión ya pagada en este keko', v: fmtCr(comisionPagada) + ' c' }) : null,
          x.vendidos.length ? h(Dato, { l: 'Ganancia ya realizada en este keko', v: (realizada > 0 ? '+' : '') + fmtCr(realizada) + ' c', c: realizada > 0 ? 'pos' : realizada < 0 ? 'neg' : '' }) : null),
        f.notas ? h('div', { className: 'suave', style: { fontSize: 12, marginBottom: 10 } }, 'Notas: ' + f.notas) : null,
        h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
          h('button', { className: 'btn', onClick: function (e) { e.stopPropagation(); props.onVerLotes(f); } }, h(Ico, { name: 'box', size: 14 }), 'Ver lotes publicados'),
          manual ? h('button', { className: 'btn btn-morado', onClick: function (e) { e.stopPropagation(); props.onCambiarPrecio(f, k.nombre); } }, h(Ico, { name: 'edit', size: 14 }), 'Cambiar precio') : null))));
    }
    return trs;
  }

  // La tarjeta de un keko y, dentro, una barrera por furni: si uno trae un dato raro, solo
  // su fila lo dice; si falla la tarjeta, los demas kekos siguen.
  function bloqueDe(b) {
    var manual = esManual(b.keko);
    return h(BloqueKeko, { key: b.keko.clave, keko: b.keko, resumen: resumenBloque(b.items), composicion: composicionMercadillo(b.items),
        textos: TEXTOS_COMPOSICION },
      h('table', { className: 'tabla tabla-merc' },
        h(Columnas, { anchos: manual ? ANCHOS_MANUAL : ANCHOS }),
        h('thead', null, h('tr', null,
          h('th', null, 'Furni'), h('th', { className: 'r' }, 'Publicados'), h('th', { className: 'r' }, 'Costo prom.'),
          h('th', { className: 'r', title: manual ? 'Clic en un precio para cambiarlo: en ' + b.keko.nombre + ' los precios los llevas tú' : undefined }, 'Precio de lista'),
          h('th', { className: 'r' }, 'Ganancia esp.'),
          h('th', { className: 'r', 'data-tip': 'Lo que ganarías por cada 100 c que te costó, ya sin la comisión' }, '% ROI'),
          h('th', null, 'Publicado por'),
          manual ? null : h('th', { title: 'Cuánto le falta a la oferta del Sniper más próxima a caducar (las ofertas duran ' + DIAS_CADUCIDAD + ' días). Lo que publicaste tú no lo sigue la app.' }, 'Caducidad'),
          h('th', null))),
        h('tbody', null, b.items.map(function (x) {
          var nombre = x.f && typeof x.f.nombre === 'string' ? x.f.nombre : 'este furni';
          return h(Barrera, { key: x.clave, tipo: 'fila', columnas: manual ? 8 : 9, etiqueta: '«' + nombre + '»',
              donde: 'Mercadillo › ' + nombreBloque(b.keko) + ' › ' + nombre, onVerErrores: props.onVerErrores },
            h(Dibujar, { dibujar: function () { return filasDe(x, b.keko, manual); } }));
        }))));
  }

  return h('div', { className: 'contenedor fade-in' },
    h('div', { className: 'barra' },
      h('div', { style: { position: 'relative', flex: 1, minWidth: 200 } },
        h('span', { style: { position: 'absolute', left: 11, top: 10, color: 'var(--text3)' } }, h(Ico, { name: 'search', size: 15 })),
        h('input', { className: 'inp', style: { paddingLeft: 34 }, placeholder: 'Buscar furni publicado…', value: q, onChange: function (e) { setQ(e.target.value); } })),
      h('span', { className: 'chip morado activo', style: { cursor: 'default' } },
        h(Ico, { name: 'lock', size: 12, sw: 2.2 }), furnis + (furnis === 1 ? ' furni' : ' furnis'), h('span', { className: 'mono' }, unidades + ' und'))),

    props.avisoFantasmas || null,

    visibles.length === 0
      ? h('div', { className: 'tabla-caja' }, h('div', { className: 'vacio' }, filas.length ? 'Ningún furni publicado coincide con la búsqueda.'
          : 'No tienes nada publicado en el mercadillo. Publica desde el Inventario (botón «Publicar») o deja que el Sniper lo haga.'))
      : h('div', null,
          h(IndiceKekos, { bloques: agrupado.bloques, cuenta: function (b) { return fmtCr(b.items.reduce(function (s, x) { return s + x.r.unidades; }, 0)); } }),
          h('div', { className: 'bk-lista' + (alineado.alineado ? ' alineado' : ''), ref: alineado.ref }, agrupado.bloques.map(function (b) {
            return h(Barrera, { key: b.keko.clave, tipo: 'bloque', etiqueta: 'El bloque de ' + nombreBloque(b.keko),
                donde: 'Mercadillo › ' + nombreBloque(b.keko), onVerErrores: props.onVerErrores },
              h(Dibujar, { dibujar: function () { return bloqueDe(b); } }));
          })),
          q ? null : h(KekosVacios, { nombres: agrupado.vacios, texto: 'Sin nada publicado: ' })),
    h('div', { className: 'tenue', style: { fontSize: 12, marginTop: 8 } }, 'Aquí solo está lo publicado en el mercadillo de Habbo.es. Lo que tienes en mano, lo «por revisar» del Sniper y lo vendido están en el Inventario. La ganancia esperada ya descuenta la comisión.'));
}
