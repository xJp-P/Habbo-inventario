// public/js/componentes/NovedadesModal.js — la ventana «Novedades»: que trajo cada version.
//
// La misma al abrir la app tras actualizar y desde la version de la cabecera (30-12-2026, pedido
// del dueño: sobria, al estilo de macOS, sin iconos ni tarjetas dentro). El titulo y el boton de
// cerrar quedan quietos; lo demas se desplaza: la version que corre y, debajo, las anteriores.
//
// Se cierra con el boton, con Esc o con un clic fuera. Un clic fuera es pulsar Y soltar fuera: si
// se selecciona texto y se suelta el raton sobre el fondo, no se cierra. Al abrir, el teclado ya
// desplaza el texto; al cerrar, el foco vuelve a donde estaba.
//
// props: desde (version de arriba), onClose

import { h, useEffect, useRef } from '../core/react.js';
import { historialDeNovedades } from '../core/novedades.js';
import { Ico } from './iconos.js';

export function NovedadesModal(props) {
  var cuerpo = useRef(null), cerrarBoton = useRef(null), fuera = useRef(false);
  var onClose = useRef(null); onClose.current = props.onClose;

  useEffect(function () {
    var antes = document.activeElement;
    cuerpo.current.focus({ preventScroll: true });
    function tecla(e) {
      if (e.key === 'Escape') { e.stopPropagation(); onClose.current(); }
      // Solo hay dos paradas: el texto y el boton. El foco no se va a la app de atras.
      if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === cerrarBoton.current ? cuerpo : cerrarBoton).current.focus(); }
    }
    document.addEventListener('keydown', tecla, true);
    return function () {
      document.removeEventListener('keydown', tecla, true);
      if (antes && antes !== document.body && document.contains(antes)) antes.focus({ preventScroll: true });
    };
  }, []);

  return h('div', { className: 'modal-overlay',
    onMouseDown: function (e) { fuera.current = e.target === e.currentTarget; },
    onClick: function (e) { if (fuera.current && e.target === e.currentTarget) props.onClose(); } },
    h('div', { className: 'modal-sheet nv', role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'nv-titulo' },
      h('div', { className: 'nv-cab' },
        h('h2', { id: 'nv-titulo' }, 'Novedades'),
        h('button', { type: 'button', className: 'redondo nv-x', ref: cerrarBoton, onClick: props.onClose, 'aria-label': 'Cerrar' }, h(Ico, { name: 'x', size: 14, sw: 2.2 }))),
      h('div', { className: 'nv-cuerpo', ref: cuerpo, tabIndex: 0, role: 'region', 'aria-labelledby': 'nv-titulo' },
        historialDeNovedades(props.desde).map(function (v) {
          return h('section', { key: v.version, className: 'nv-version' },
            h('h3', null, v.version),
            v.secciones.map(function (s, i) {
              return h('div', { key: i, className: 'nv-seccion' }, h('h4', null, s.titulo),
                s.parrafos.map(function (p, j) { return h('p', { key: j }, p); }));
            }));
        }))));
}
