// public/js/vistas/Mercadillo.js — lo que tienes PUBLICADO en el mercadillo de Habbo.es.
//
// Solo aparecen furnis con unidades publicadas (por el Sniper o por ti). Lo que tienes en
// mano (Comprado), lo "por revisar" del Sniper y lo vendido viven en el Inventario.
//
// Igual que el Inventario (v1.6.0), en un bloque por keko (componentes/BloquesKeko.js):
// primero los kekos manuales, luego los de los Snipers (cada grupo del mas antiguo al mas
// nuevo) y al final lo publicado sin keko. Ningun bloque se pliega ni se recorta. Cada
// fila resume SOLO lo publicado de ese furni EN ESE KEKO, lote por lote con la comision del
// mercadillo (core/comision.js, resumenPublicado), y cuadra: Entraría total − Costo total =
// Ganancia esp. Las columnas (nombres, orden y cuales se van con poco ancho) son las de toda la
// app: core/columnas.js. "Vendido" y "Retirar" (este solo si hay algo publicado por ti) abren un
// modal que pregunta cuantas unidades y, si hay varios precios de lista, de cual; se aplican FIFO
// y solo en ese keko (migracion 20261014000000). Clic en la fila: el detalle, solo con lo que la
// fila no dice (core/comision.js, detallePublicado;
// 30-12-2026). Desde la v1.8.0, la cabecera de cada bloque es el encabezado C del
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
// Kekos manuales (v2.1.0, maqueta aprobada el 19-10-2026): no tienen Caducidad (la app no sigue
// sus ofertas) y su espacio lo toma «Publicado por» (decision 5A revisada): los numeros quedan
// alineados con los de los kekos con Sniper. Su precio se cambia con un clic (lapiz;
// props.onCambiarPrecio abre CambiarPrecioModal); en un keko con Sniper sigue el candado: el
// precio lo lleva el Sniper.

import { h, useState, useMemo, useEffect } from '../core/react.js';
import { fmtCr, fmtLg, fmtRoi, fmtSigno, tonoDe, redondo1 } from '../core/format.js';
import { normalizar } from '../core/ui.js';
import { Ico } from '../componentes/iconos.js';
import { NombreFurni, EtiquetaCaducada, AYUDA_CADUCADA } from '../componentes/base.js';
import { caducidadDeFila, unidadesCaducadas, retirable, textoTiempo, pronto, vence, DIAS_CADUCIDAD } from '../core/caducidad.js';
import { BloqueKeko, IndiceKekos, KekosVacios, Columnas, Titulos, useEscalon, nombreBloque } from '../componentes/BloquesKeko.js';
import { Barrera, Dibujar } from '../componentes/Barrera.js';
import { agruparPorKeko, ambitoDe, claveKeko, clavesSniper, enKekoManual } from '../core/kekos.js';
import { resumenPublicado, roiPublicado, detallePublicado } from '../core/comision.js';
import { enLingos } from '../core/tablero.js';
import { columnasDe, anchosDe, minimosDe, ocultasDe, ultimoEscalon, claseDe } from '../core/columnas.js';
import { diaYHora } from '../core/historial.js';
import { EtiquetaFantasma } from '../componentes/Fantasmas.js';
import { unidadesFantasma } from '../core/fantasmas.js';
import { composicionMercadillo } from '../core/grupos.js';

function rangoLista(r) {
  return fmtLg(r.listaMin) + (r.listaMin === r.listaMax ? '' : '–' + fmtLg(r.listaMax));
}

// Un dato del detalle: el titulo encima y la cifra debajo, en creditos; en lingos, en el globo. La
// cifra es la de todas las unidades; si son varias, al lado va la de cada una.
function DatoDetalle(props) {
  var d = props.d;
  if (d.clave === 'roi') return h('dl', null, h('dt', null, d.titulo), h('dd', { className: tonoDe(d.roi) }, fmtRoi(d.roi)));
  return h('dl', { 'data-tip': d.valor === null ? 'Ningún precio cubre lo que costó' : enLingos(d.valor, props.tasa, d.signo) + (d.pagada > 0 ? ' · ya sin los ' + fmtCr(d.pagada) + ' c de comisión' : '') },
    h('dt', null, d.titulo),
    h('dd', { className: d.tono || '' }, d.valor === null ? '—' : [d.signo ? fmtSigno(d.valor) : fmtLg(d.valor), h('i', { key: 'c' }, 'c'),
      d.cu ? h('small', { key: 'u' }, (d.cu.prom ? 'prom. ' : '') + fmtLg(redondo1(d.cu.valor)) + ' c/u') : d.nota ? h('small', { key: 'n' }, d.nota) : null]));
}

// Quien publico lo de este furni: Sniper, Manual (tu) o Ambos; cuantas caducaron y cuantas
// son fantasma (v1.10.1).
function PublicadoPor(props) {
  var r = props.r, ambos = r.sniper && r.manual;
  var tip = ambos ? fmtCr(r.sniper) + ' und del Sniper y ' + fmtCr(r.manual) + ' und publicadas por ti' : (r.sniper || r.manual) + ' und publicadas por ' + (r.sniper ? 'el Sniper' : 'ti');
  return h('span', { style: { display: 'inline-flex', gap: 4, flexWrap: 'wrap' } },
    h('span', { className: 'tag ' + (ambos ? 'tag-gris' : r.sniper ? 'tag-morado' : 'tag-azul'), 'data-tip': tip }, h(Ico, { name: r.sniper ? 'radar' : 'store', size: 11 }), ambos ? 'Ambos' : r.sniper ? 'Sniper' : 'Manual'),
    props.caducadas ? h(EtiquetaCaducada, { n: props.caducadas }) : null,
    props.fantasmas ? h(EtiquetaFantasma, { n: props.fantasmas }) : null);
}

// El precio de lista de una fila. En un keko manual se cambia con un clic (lapiz; la celda se
// resalta al pasar el raton). En uno con Sniper, el candado: el precio lo lleva el Sniper.
export function PrecioLista(props) {
  var largo = props.texto.length > 11 ? ' largo' : '';   // «12.990–13.450»
  if (props.manual) {
    return h('button', { type: 'button', className: 'precio-ed mono' + largo, title: 'Cambiar el precio de lista (en ' + props.keko.nombre + ' lo llevas tú)',
        onClick: function (e) { e.stopPropagation(); props.onCambiar(); } },
      h('span', { className: 'lapiz' }, h(Ico, { name: 'edit', size: 12, sw: 2.2 })), props.texto);
  }
  return h('span', { className: 'precio-fijo' + largo, title: props.keko && props.keko.origen === 'sniper'
      ? 'En ' + props.keko.nombre + ' el precio lo controla el Sniper: si lo cambias en Habbo (retirar y volver a publicar), el Sniper lo registra solo.'
      : props.keko && props.keko.origen === 'sin' ? 'Lo que está sin keko no cambia de precio aquí: el precio solo se cambia en un keko manual.' : undefined },
    h(Ico, { name: 'lock', size: 11, sw: 2.2 }), props.texto);
}

// La columna «Caducidad»: cuanto le falta a la oferta del Sniper mas proxima a caducar. Lo
// que publicaste tu no lo sigue la app: guion.
function CeldaCaducidad(props) {
  var c = caducidadDeFila(props.lotes, props.ahora);
  if (!c.unidades) return h('span', { className: 'tenue', title: 'Lo publicaste tú: la app no sigue la caducidad de tus ofertas' }, '—');
  if (c.proxima) {
    var l = c.proxima.lote;
    return h('div', { title: 'La oferta del Sniper más próxima a caducar (lote Nº ' + l.id + ') vence el ' + diaYHora(vence(l)) + '. Las ofertas duran ' + DIAS_CADUCIDAD + ' días.' },
      h('div', { className: 'caducidad' + (pronto(c.proxima.ms) ? ' pronto' : '') }, 'en ' + textoTiempo(c.proxima.ms)),
      h('div', { className: 'caducidad-sub' }, diaYHora(vence(l))));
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
var AYUDA_CADUCIDAD = { ayuda: 'Cuánto le falta a la oferta del Sniper más próxima a caducar (las ofertas duran ' + DIAS_CADUCIDAD + ' días). Lo que publicaste tú no lo sigue la app' };
var TEXTOS_COMPOSICION = { titulo: 'Entraría total, por furni',
  pie: 'Lo que recibirías, ya sin la comisión, si se vende todo lo publicado en este keko.' };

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
  var medida = useEscalon(minimosDe('mercadillo'));
  var angosta = medida.escalon === ultimoEscalon('mercadillo');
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

  function filasDe(x, k, manual, cols) {
    var f = x.f; var r = x.r;
    var abiertoEste = abierto === x.clave || abierto === f.id;
    var roi = roiPublicado(r);
    var caducadas = unidadesCaducadas(x.publicados, ahora, sniper);
    var fantasmas = unidadesFantasma(x.publicados, props.fantasmaIds);
    function celda(clave, contenido, tip, clase) {
      return h('td', { key: clave, className: claseDe(clave) + (clase ? ' ' + clase : ''), 'data-tip': tip || null }, contenido);
    }
    function boton(icono, texto, titulo, fn) {
      return h('button', { className: 'btn btn-chico', title: titulo, onClick: function (e) { e.stopPropagation(); fn(f, ambitoDe(k)); } }, h(Ico, { name: icono, size: icono === 'lock' ? 11 : 12 }), texto);
    }
    var tonoGan = tonoDe(r.ganancia);
    var costos = x.publicados.map(function (l) { return l.precio_compra_cr; });
    var unCosto = Math.min.apply(null, costos) === Math.max.apply(null, costos);
    var ocultas = ocultasDe('mercadillo', cols);
    var porQuien = h(PublicadoPor, { r: r, caducadas: caducadas, fantasmas: fantasmas });
    var celdas = {
      furni: h('td', { key: 'furni' }, h(NombreFurni, { furni: f, ltds: r.ltds.slice().sort(function (a, b) { return a - b; }), sub: angosta ? 'costó ' + fmtCr(r.costo) + ' c' : null })),
      cant: celda('cant', fmtCr(r.unidades), null, r.unidades === 1 ? 'tenue' : 'h-varias'),
      cu: celda('cu', r.costoPromedio === null ? '—' : [unCosto ? null : h('small', { key: 'p', className: 'iv-prom' }, 'prom.'), fmtLg(redondo1(r.costoPromedio))],
        r.costoPromedio === null ? null : enLingos(r.costoPromedio, props.tasa) + (unCosto ? '' : ' · promedio de ' + x.publicados.length + ' lotes')),
      costo: celda('costo', fmtCr(r.costo), enLingos(r.costo, props.tasa)),
      lista: celda('lista', h(PrecioLista, { texto: rangoLista(r), keko: k, manual: manual, onCambiar: function () { props.onCambiarPrecio(f, k.nombre); } })),
      entraria: celda('entraria', fmtCr(r.neto), enLingos(r.neto, props.tasa) + (r.unidades > 1 ? ' · ' + fmtLg(redondo1(r.neto / r.unidades)) + ' c/u' + (r.listaMin === r.listaMax ? '' : ' en promedio') : '')),
      gan: celda('gan', fmtSigno(r.ganancia), enLingos(r.ganancia, props.tasa, true) + (r.comision ? ' · ya sin ' + fmtCr(r.comision) + ' c de comisión' : '') + (ocultas.roi ? ' · ' + fmtRoi(roi) + ' de ROI' : ''), tonoGan),
      roi: celda('roi', fmtRoi(roi), roi === null ? 'No te costó nada: no hay con qué comparar la ganancia' : null, tonoGan),
      por: h('td', { key: 'por' }, porQuien),
      cad: h('td', { key: 'cad' }, h(CeldaCaducidad, { lotes: x.publicados, ahora: ahora })),
      bot: celda('bot', h('span', { style: { display: 'inline-flex', gap: 6 } },
        boton('lock', 'Vendido', 'Registrar la venta de unidades publicadas en este keko', props.onVender),
        r.manual || x.publicados.some(function (l) { return retirable(l, ahora); }) ? boton('undo', 'Retirar', r.manual ? 'Quitaste del mercadillo lo que publicaste tú en este keko (o lo del Sniper ya caducado): vuelve a Comprado'
          : 'Su oferta caducó: ya no está a la venta. Vuelve a Comprado', props.onRetirar) : null)),
    };
    var trs = [h('tr', { key: x.clave, className: 'fila' + (abiertoEste ? ' abierta' : ''), onClick: function () { setAbierto(abiertoEste ? null : x.clave); } },
      cols.map(function (c) { return celdas[c.clave]; }))];
    if (abiertoEste) {
      trs.push(h('tr', { key: x.clave + '-d' }, h('td', { colSpan: cols.length, className: 'detalle' },
        h('div', { className: 'md h-md' },
          detallePublicado(r, x.vendidos, ocultas).map(function (d) { return h(DatoDetalle, { key: d.clave, d: d, tasa: props.tasa }); }),
          ocultas.por ? h('dl', { key: 'por' }, h('dt', null, 'Publicado por'), h('dd', null, porQuien)) : null,
          h('div', { className: 'md-enl' },
            h('button', { type: 'button', onClick: function (e) { e.stopPropagation(); props.onVerLotes(f); } }, 'Ver lotes'),
            manual ? h('button', { type: 'button', onClick: function (e) { e.stopPropagation(); props.onCambiarPrecio(f, k.nombre); } }, 'Cambiar precio') : null),
          f.notas ? h('p', { className: 'md-notas' }, 'Notas: ' + f.notas) : null))));
    }
    return trs;
  }

  // La tarjeta de un keko y, dentro, una barrera por furni: si uno trae un dato raro, solo
  // su fila lo dice; si falla la tarjeta, los demas kekos siguen.
  function bloqueDe(b) {
    var manual = esManual(b.keko);
    var cols = columnasDe('mercadillo', medida.escalon, manual);
    return h(BloqueKeko, { key: b.keko.clave, keko: b.keko, resumen: resumenBloque(b.items), composicion: composicionMercadillo(b.items),
        textos: TEXTOS_COMPOSICION },
      h('table', { className: 'tabla tabla-merc' + (angosta ? ' merc-ang' : '') },
        h(Columnas, { anchos: anchosDe(cols) }),
        h(Titulos, { cols: cols, otros: { cad: AYUDA_CADUCIDAD, lista: manual ? { ayuda: 'Clic en un precio para cambiarlo: en ' + b.keko.nombre + ' los precios los llevas tú' } : null } }),
        h('tbody', null, b.items.map(function (x) {
          var nombre = x.f && typeof x.f.nombre === 'string' ? x.f.nombre : 'este furni';
          return h(Barrera, { key: x.clave, tipo: 'fila', columnas: cols.length, etiqueta: '«' + nombre + '»',
              donde: 'Mercadillo › ' + nombreBloque(b.keko) + ' › ' + nombre, onVerErrores: props.onVerErrores },
            h(Dibujar, { dibujar: function () { return filasDe(x, b.keko, manual, cols); } }));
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
          h('div', { className: 'bk-lista', ref: medida.ref }, agrupado.bloques.map(function (b) {
            return h(Barrera, { key: b.keko.clave, tipo: 'bloque', etiqueta: 'El bloque de ' + nombreBloque(b.keko),
                donde: 'Mercadillo › ' + nombreBloque(b.keko), onVerErrores: props.onVerErrores },
              h(Dibujar, { dibujar: function () { return bloqueDe(b); } }));
          })),
          q ? null : h(KekosVacios, { nombres: agrupado.vacios, texto: 'Sin nada publicado: ' })),
    h('div', { className: 'tenue', style: { fontSize: 12, marginTop: 8 } }, 'Aquí solo está lo publicado en el mercadillo de Habbo.es. Lo que tienes en mano, lo «por revisar» del Sniper y lo vendido están en el Inventario. La ganancia esperada ya descuenta la comisión.'));
}
