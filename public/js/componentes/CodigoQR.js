// public/js/componentes/CodigoQR.js — un codigo QR dibujado en la ventana (core/qr.js).
//
// Siempre negro sobre blanco y con el margen de 4 cuadros que pide la norma, tambien en el tema
// oscuro: sin el, muchas camaras no lo encuentran. Cada cuadro mide `modulo` pixeles enteros, asi
// que un texto mas largo da un codigo mas grande, no uno mas dificil de leer.
// props: texto, modulo (4), etiqueta (para lectores de pantalla: nunca el contenido).

import { h, useMemo } from '../core/react.js';
import { matrizQR, trazoQR } from '../core/qr.js';

var MARGEN = 4;

export function CodigoQR(props) {
  var q = useMemo(function () { var m = matrizQR(props.texto); return { lado: m.length + 2 * MARGEN, d: trazoQR(m) }; }, [props.texto]);
  var px = q.lado * (props.modulo || 4);
  return h('svg', { className: 'qr', width: px, height: px, viewBox: [-MARGEN, -MARGEN, q.lado, q.lado].join(' '), shapeRendering: 'crispEdges', role: 'img', 'aria-label': props.etiqueta },
    h('path', { d: q.d, fill: '#000' }));
}
