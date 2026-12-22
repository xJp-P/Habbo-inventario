// public/js/core/anchos.js — el ancho de las columnas cuando sobra pantalla (v2.2.0).
//
// Hasta 1180 px de contenido, cada columna mide lo de siempre. Con mas (una pantalla completa),
// lo que sobra se reparte: el 72 % entre las columnas del medio, cada una segun su ancho, y el
// resto para la del furni. Asi el nombre y sus numeros no quedan en puntas opuestas de la fila
// (maqueta aprobada el 21-12-2026, opcion A).
//
// Lo calcula el navegador con la variable --extra que pone useAlineado (componentes/BloquesKeko.js)
// en la lista: cambiar el tamaño de la ventana no vuelve a dibujar ninguna fila, y la tabla de
// los lotes de cada furni, que esta dentro, coincide con la de afuera.
// Funciones puras, sin React: las prueba scripts/verificar.js.

export var ANCHO_BASE = 1180;
var REPARTO = 0.72;
var TOPE = 0.9;   // una columna crece, como mucho, el 90 %

// Cuanto mide la lista por encima de lo de siempre.
export function sobraDe(ancho) { return Math.max(0, Math.round(ancho) - ANCHO_BASE); }

// El estilo de cada <col>. `anchos`: px, y null la del furni (se queda con el resto). La ultima
// (los botones) no crece; con `fijarPrimera`, la primera (el numero del lote) tampoco.
export function estiloColumnas(anchos, fijarPrimera) {
  function crece(x, i) { return !!x && i < anchos.length - 1 && !(fijarPrimera && i === 0); }
  var total = anchos.reduce(function (s, x, i) { return s + (crece(x, i) ? x : 0); }, 0);
  var tope = Math.round(TOPE * total / REPARTO);
  return anchos.map(function (x, i) {
    if (!x) return null;
    if (!crece(x, i)) return { width: x };
    return { width: 'calc(' + x + 'px + min(var(--extra, 0px), ' + tope + 'px) * ' + (REPARTO * x / total).toFixed(5) + ')' };
  });
}
