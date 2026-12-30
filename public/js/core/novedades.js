// public/js/core/novedades.js — que novedades mostrar, y cuando.
//
// La ventana «Novedades» es una sola y se abre de dos formas: sola, una vez, al abrir la app
// despues de actualizar; y cuando se quiera, desde la version de la cabecera. En las dos muestra
// lo mismo: la version que corre arriba y las anteriores debajo.
//
// Sola, si la ultima version vista (`localStorage.lastSeenVersion`) es otra, incluida ninguna
// (primer arranque o datos borrados), y la que corre tiene entrada en CHANGELOGS. Despues se
// guarda como vista.
//
// Para revisar el texto antes de publicar: `?novedades` en la direccion (o `--novedades` al
// arrancar) la abre aunque ya se haya visto; si la version que corre no tiene entrada, desde la
// mas reciente. `?novedades=1.3.0` la abre desde esa version.
// Modulo aparte, sin React, para que npm run verificar lo pruebe.

import { CHANGELOGS } from '../datos/changelogs.js';

export var CLAVE_VISTA = 'lastSeenVersion';

function comparar(a, b) {
  var x = String(a).split('.').map(Number); var y = String(b).split('.').map(Number);
  for (var i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

// Lo que pinta la ventana: [{ version, secciones: [{ titulo, parrafos }] }], de `desde` hacia
// atras. Una version mas nueva que la que corre no sale: su texto puede estar a medio escribir.
export function historialDeNovedades(desde, changelogs) {
  var cl = changelogs || CHANGELOGS;
  return Object.keys(cl).filter(function (v) { return comparar(v, desde) <= 0; })
    .sort(function (a, b) { return comparar(b, a); })
    .map(function (v) {
      return { version: v, secciones: cl[v].map(function (s) { return { titulo: s[0], parrafos: s.slice(1) }; }) };
    });
}

export function ultimaVersionConNovedades(changelogs) {
  var versiones = Object.keys(changelogs || CHANGELOGS).sort(comparar);
  return versiones.length ? versiones[versiones.length - 1] : null;
}

// Lo que pide la direccion: null (nada), true (previsualizar) o una version concreta.
export function previsualizacionPedida(busqueda) {
  var m = /[?&]novedades(?:=([0-9]+\.[0-9]+\.[0-9]+))?(?:&|$)/.exec(busqueda || '');
  return m ? (m[1] || true) : null;
}

// La version desde la que se abre sola al arrancar, o null si no toca. `vista`: la ultima version
// vista (o null).
export function novedadesAMostrar(opciones) {
  var cl = opciones.changelogs || CHANGELOGS;
  var version = opciones.version;
  var forzar = opciones.forzar;
  if (forzar) {
    var elegida = typeof forzar === 'string' ? forzar : (cl[version] ? version : ultimaVersionConNovedades(cl));
    return elegida && cl[elegida] ? elegida : null;
  }
  return version && opciones.vista !== version && cl[version] ? version : null;
}
