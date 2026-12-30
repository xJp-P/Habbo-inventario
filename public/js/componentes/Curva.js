// public/js/componentes/Curva.js — la curva de la ganancia realizada (Resumen, «El titular»). Solo
// dibuja y avisa que tramo miras (onActivo): la cifra la cambia el titular, sin cajas encima de la
// grafica (maqueta del 30-12-2026, idea 1). Lo que viene despues del tramo se atenua.
//   puntos, por: core/curva.js (acumulada) · activo: indice o null · onActivo(i | null)
//   onAbrir(punto): clic o Enter en un tramo · aUnidad(cr): creditos → lo que se muestra
//   textoEje(valor): el numero de una linea del eje

import { h, useState, useEffect, useRef } from '../core/react.js';
import { trazo, pasoEje, marcasEje } from '../core/curva.js';

var ALTO = 250, ABAJO = 24, ARRIBA = 14;

export function Curva(props) {
  var ref = useRef(null);
  var sW = useState(0); var W = sW[0]; var setW = sW[1];
  useEffect(function () {
    var nodo = ref.current, cuadro = 0;
    if (!nodo) return undefined;
    function medir() { cuadro = 0; setW(nodo.clientWidth); }
    medir();
    // En el cuadro siguiente, como useAlineado: si no, «ResizeObserver loop» enciende el boton rojo.
    var ro = window.ResizeObserver ? new ResizeObserver(function () { if (!cuadro) cuadro = requestAnimationFrame(medir); }) : null;
    if (ro) ro.observe(nodo);
    return function () { if (ro) ro.disconnect(); cancelAnimationFrame(cuadro); };
  }, []);

  var ps = props.puntos, n = ps.length;
  function dibujo() {
    var valores = ps.map(function (p) { return p.acumulado; }).concat(props.inicio || 0);
    var max = Math.max.apply(null, valores.concat(0)), min = Math.min.apply(null, valores.concat(0));
    if (max - min < 1) max = min + 1;
    var X = function (i) { return (i + 1) / n * (W - 8); };
    var Y = function (v) { return ARRIBA + (max - v) / (max - min) * (ALTO - ARRIBA - ABAJO); };
    var linea = trazo([[0, Y(props.inicio || 0)]].concat(ps.map(function (p, i) { return [X(i), Y(p.acumulado)]; })));
    var area = linea + 'L' + X(n - 1).toFixed(1) + ' ' + Y(0).toFixed(1) + 'L0 ' + Y(0).toFixed(1) + 'Z';
    var act = props.activo !== null && props.activo !== undefined && ps[props.activo] ? props.activo : null;

    // Las lineas del eje, en la unidad que se muestra.
    var maxU = props.aUnidad(max), paso = pasoEje(maxU), ejes = [];
    for (var v = paso; paso && v <= maxU * 1.0001; v += paso) {
      var y = Y(max * v / maxU);
      ejes.push(h('line', { key: 'l' + v, x1: 0, x2: W, y1: y, y2: y, stroke: 'var(--border)' }), h('text', { key: 't' + v, x: 0, y: y - 6 }, props.textoEje(v)));
    }
    var fechas = marcasEje(ps, props.por, props.ahora).filter(function (m) { return !m.i || (X(m.i) > 78 && X(m.i) < W - 58); });
    var trazos = function (k) {
      return [h('path', { key: 'a' + k, d: area, fill: 'var(--green)', opacity: 0.055 }),
        h('path', { key: 'b' + k, d: linea, fill: 'none', stroke: 'var(--green)', strokeWidth: 2.25, strokeLinecap: 'round' })];
    };
    function elegir(e) {
      var r = e.currentTarget.getBoundingClientRect();
      return Math.max(0, Math.min(n - 1, Math.round((e.clientX - r.left) / (W - 8) * n) - 1));
    }
    return h('svg', { height: ALTO, viewBox: '0 0 ' + W + ' ' + ALTO, tabIndex: 0, role: 'img', className: act !== null ? 'vivo' : '',
        'aria-label': props.etiqueta + '. Flechas para recorrerla; Enter abre ese tramo en el Historial.',
        onPointerMove: function (e) { var i = elegir(e); if (i !== props.activo) props.onActivo(i); },
        onPointerLeave: function () { props.onActivo(null); }, onBlur: function () { props.onActivo(null); },
        onClick: function (e) { props.onAbrir(ps[elegir(e)]); },
        onKeyDown: function (e) {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            var de = act === null ? (e.key === 'ArrowLeft' ? n - 1 : -1) : act;
            props.onActivo(Math.max(0, Math.min(n - 1, de + (e.key === 'ArrowLeft' ? (act === null ? 0 : -1) : 1))));
          } else if (e.key === 'Enter' && act !== null) props.onAbrir(ps[act]);
          else if (e.key === 'Escape') props.onActivo(null);
        } },
      ejes,
      h('line', { x1: 0, x2: W, y1: Y(0), y2: Y(0), stroke: 'var(--border2)' }),
      h('clipPath', { id: 'rz-hasta' }, h('rect', { x: -6, y: 0, height: ALTO, width: act === null ? W + 12 : X(act) + 6 })),
      h('g', { className: 'rz-lejos' }, trazos('f'), h('circle', { cx: X(n - 1), cy: Y(ps[n - 1].acumulado), r: 4.5, fill: 'var(--green)' })),
      h('g', { clipPath: 'url(#rz-hasta)' }, trazos('c')),
      fechas.map(function (m) { return h('text', { key: 'f' + m.i, x: m.i ? X(m.i) : 0, y: ALTO - 3, textAnchor: m.i ? 'middle' : 'start' }, m.texto); }),
      h('text', { x: W, y: ALTO - 3, textAnchor: 'end' }, 'hoy'),
      act === null ? null : h('g', null,
        h('line', { x1: X(act), x2: X(act), y1: ARRIBA, y2: ALTO - ABAJO, stroke: 'var(--text3)', opacity: 0.55 }),
        h('circle', { cx: X(act), cy: Y(ps[act].acumulado), r: 5, fill: 'var(--green)', stroke: 'var(--bg)', strokeWidth: 2 })));
  }
  return h('div', { className: 'rz-graf', ref: ref }, W > 0 && n ? dibujo() : null);
}
