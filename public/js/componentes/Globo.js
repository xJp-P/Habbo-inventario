// public/js/componentes/Globo.js — el globo pequeño de la app: cualquier elemento con data-tip
// lo muestra al pasar el raton, con los colores del tema (30-12-2026: el dueño no quiere bloques
// blancos sobre Grafito, y el title del sistema tampoco sigue el tema). Uno solo para toda la
// app (lo pone app.js); se mueve a mano, sin volver a dibujar nada.

import { h, useEffect, useRef } from '../core/react.js';

export function Globo() {
  var ref = useRef(null);
  useEffect(function () {
    var g = ref.current, de = null;
    function quitar() { de = null; g.classList.remove('si'); }
    function mirar(e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
      if (t === de && t) return;
      if (!t || !t.getAttribute('data-tip')) { if (de) quitar(); return; }
      de = t;
      g.textContent = t.getAttribute('data-tip');
      var r = t.getBoundingClientRect(), an = g.offsetWidth, al = g.offsetHeight;
      var arriba = r.top - al - 7;
      g.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - an - 8, r.left + r.width / 2 - an / 2))) + 'px';
      g.style.top = Math.round(arriba < 8 ? r.bottom + 7 : arriba) + 'px';
      g.classList.add('si');
    }
    document.addEventListener('pointerover', mirar);
    document.addEventListener('pointerdown', quitar);
    document.addEventListener('scroll', quitar, true);
    document.documentElement.addEventListener('pointerleave', quitar);
    return function () {
      document.removeEventListener('pointerover', mirar);
      document.removeEventListener('pointerdown', quitar);
      document.removeEventListener('scroll', quitar, true);
      document.documentElement.removeEventListener('pointerleave', quitar);
    };
  }, []);
  return h('div', { className: 'tip', ref: ref, role: 'tooltip' });
}
