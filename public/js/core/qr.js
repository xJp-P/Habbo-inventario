// public/js/core/qr.js — un codigo QR a partir de un texto, sin librerias (v2.3.1).
//
// Lo usa el asistente del widget del iPhone. El codigo de conexion lleva el token, asi que se
// arma aqui, en la memoria de la ventana: no pasa por el servidor, ni por un archivo, ni por un
// registro, ni por un servicio de internet.
//
// Norma ISO/IEC 18004, lo justo: modo byte (UTF-8) y correccion L, la que deja los cuadros mas
// grandes (se lee en una pantalla, no en un papel arrugado). Versiones 1 a 40: 2.953 bytes.
// Funciones puras: las prueba scripts/verificar.js, que lo vuelve a leer cuadro a cuadro.

// Por version (posicion 0 = version 1), con correccion L.
var CORRECCION = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
var BLOQUES = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25];

// Las ocho mascaras de la norma: se elige la que deja el dibujo mas facil de leer.
var MASCARAS = [
  function (x, y) { return (x + y) % 2 === 0; },
  function (x, y) { return y % 2 === 0; },
  function (x) { return x % 3 === 0; },
  function (x, y) { return (x + y) % 3 === 0; },
  function (x, y) { return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; },
  function (x, y) { return (x * y) % 2 + (x * y) % 3 === 0; },
  function (x, y) { return ((x * y) % 2 + (x * y) % 3) % 2 === 0; },
  function (x, y) { return ((x + y) % 2 + (x * y) % 3) % 2 === 0; },
];

// Centros de los cuadros de alineacion de una version (los mismos en x y en y).
function alineacion(v) {
  if (v === 1) return [];
  var n = Math.floor(v / 7) + 2; var lado = 17 + 4 * v;
  var paso = v === 32 ? 26 : Math.ceil((lado - 13) / (2 * n - 2)) * 2;
  var r = [6];
  for (var i = n - 2; i >= 0; i--) r.push(lado - 7 - i * paso);
  return r;
}

// Bytes que caben en una version (datos + correccion).
function capacidad(v) {
  var modulos = (16 * v + 128) * v + 64;
  if (v >= 2) { var n = Math.floor(v / 7) + 2; modulos -= (25 * n - 10) * n - 55; if (v >= 7) modulos -= 36; }
  return Math.floor(modulos / 8);
}

// Producto en el campo de Galois de la norma (x^8 + x^4 + x^3 + x^2 + 1).
function por(a, b) {
  var r = 0;
  for (var i = 7; i >= 0; i--) { r = (r << 1) ^ ((r >>> 7) * 0x11D); r ^= ((b >>> i) & 1) * a; }
  return r;
}

// Bytes de correccion Reed-Solomon de un bloque.
function correccion(datos, n) {
  var divisor = []; var raiz = 1; var i, j;
  for (i = 0; i < n; i++) divisor.push(i === n - 1 ? 1 : 0);
  for (i = 0; i < n; i++) {
    for (j = 0; j < n; j++) { divisor[j] = por(divisor[j], raiz); if (j + 1 < n) divisor[j] ^= divisor[j + 1]; }
    raiz = por(raiz, 2);
  }
  var resto = divisor.map(function () { return 0; });
  datos.forEach(function (b) {
    var f = b ^ resto.shift(); resto.push(0);
    divisor.forEach(function (d, k) { resto[k] ^= por(d, f); });
  });
  return resto;
}

// El texto, como los bytes que se dibujan: cabecera, datos, relleno y correccion, intercalados.
function bytesDe(texto) {
  var datos = Array.from(new TextEncoder().encode(texto));
  var v = 1; var utiles, largo;
  for (; ; v++) {
    if (v > 40) throw new Error('El texto no cabe en un codigo QR.');
    utiles = capacidad(v) - CORRECCION[v - 1] * BLOQUES[v - 1];
    largo = v < 10 ? 8 : 16;
    if (4 + largo + datos.length * 8 <= utiles * 8) break;
  }
  var bits = [];
  function pon(valor, n) { for (var i = n - 1; i >= 0; i--) bits.push((valor >>> i) & 1); }
  pon(4, 4); pon(datos.length, largo);
  datos.forEach(function (b) { pon(b, 8); });
  pon(0, Math.min(4, utiles * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  for (var r = 0xEC; bits.length < utiles * 8; r ^= 0xEC ^ 0x11) pon(r, 8);
  var bytes = [];
  for (var i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  var nb = BLOQUES[v - 1]; var ec = CORRECCION[v - 1]; var corto = Math.floor(utiles / nb); var cortos = nb - utiles % nb;
  var bloques = []; var desde = 0;
  for (var b = 0; b < nb; b++) { var hasta = desde + corto + (b < cortos ? 0 : 1); bloques.push(bytes.slice(desde, hasta)); desde = hasta; }
  var correcciones = bloques.map(function (x) { return correccion(x, ec); });
  var todo = []; var k;
  for (k = 0; k <= corto; k++) bloques.forEach(function (x) { if (k < x.length) todo.push(x[k]); });
  for (k = 0; k < ec; k++) correcciones.forEach(function (x) { todo.push(x[k]); });
  return { version: v, bytes: todo };
}

// Lo facil o dificil que es de leer un dibujo (la norma: menos es mejor).
function castigo(m) {
  var n = m.length; var total = 0; var negros = 0; var x, y;
  function linea(celda) {
    var igual = 0; var antes = null; var tira = '';
    for (var i = 0; i < n; i++) {
      var c = celda(i); tira += c ? '1' : '0';
      if (c === antes) { igual++; if (igual === 5) total += 3; else if (igual > 5) total++; } else { antes = c; igual = 1; }
    }
    // Lo que se confunde con una esquina (1:1:3:1:1), con su margen claro a un lado.
    for (var j = 0; j + 11 <= n; j++) { var t = tira.slice(j, j + 11); if (t === '10111010000' || t === '00001011101') total += 40; }
  }
  for (y = 0; y < n; y++) {
    (function (f) { linea(function (i) { return m[f][i]; }); linea(function (i) { return m[i][f]; }); })(y);
    for (x = 0; x < n; x++) {
      if (m[y][x]) negros++;
      if (x + 1 < n && y + 1 < n && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) total += 3;
    }
  }
  return total + Math.floor(Math.abs(negros * 20 - n * n * 10) / (n * n)) * 10;
}

// La matriz del codigo: filas de true (negro) y false (blanco), sin el margen.
export function matrizQR(texto) {
  var q = bytesDe(texto); var v = q.version; var n = 17 + 4 * v;
  var m = []; var fijo = []; var x, y;
  for (y = 0; y < n; y++) { m.push(new Array(n).fill(false)); fijo.push(new Array(n).fill(false)); }
  function pon(px, py, negro) { if (px >= 0 && py >= 0 && px < n && py < n) { m[py][px] = !!negro; fijo[py][px] = true; } }

  for (x = 0; x < n; x++) { pon(x, 6, x % 2 === 0); pon(6, x, x % 2 === 0); }                    // las reglas
  [[3, 3], [n - 4, 3], [3, n - 4]].forEach(function (c) {                                       // las tres esquinas
    for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) { var d = Math.max(Math.abs(dx), Math.abs(dy)); pon(c[0] + dx, c[1] + dy, d !== 2 && d !== 4); }
  });
  var al = alineacion(v); var u = al.length - 1;
  al.forEach(function (cx, i) {
    al.forEach(function (cy, j) {
      if ((i === 0 && j === 0) || (i === 0 && j === u) || (i === u && j === 0)) return;        // ahi van las esquinas
      for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) pon(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    });
  });
  function formato(mascara) {
    var datos = (1 << 3) | mascara; var resto = datos; var i;                                    // 1 = correccion L
    for (i = 0; i < 10; i++) resto = (resto << 1) ^ ((resto >>> 9) * 0x537);
    var bits = ((datos << 10) | resto) ^ 0x5412;
    function b(k) { return (bits >>> k) & 1; }
    for (i = 0; i <= 5; i++) pon(8, i, b(i));
    pon(8, 7, b(6)); pon(8, 8, b(7)); pon(7, 8, b(8));
    for (i = 9; i < 15; i++) pon(14 - i, 8, b(i));
    for (i = 0; i < 8; i++) pon(n - 1 - i, 8, b(i));
    for (i = 8; i < 15; i++) pon(8, n - 15 + i, b(i));
    pon(8, n - 8, 1);
  }
  formato(0);
  if (v >= 7) {
    var resto = v;
    for (x = 0; x < 12; x++) resto = (resto << 1) ^ ((resto >>> 11) * 0x1F25);
    var bitsV = (v << 12) | resto;
    for (x = 0; x < 18; x++) { var lejos = n - 11 + x % 3; var cerca = Math.floor(x / 3); pon(lejos, cerca, (bitsV >>> x) & 1); pon(cerca, lejos, (bitsV >>> x) & 1); }
  }

  // Los datos, en zigzag desde abajo a la derecha, de dos en dos columnas.
  var k = 0;
  for (var col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (var f = 0; f < n; f++) {
      for (var lado = 0; lado < 2; lado++) {
        var px = col - lado; var py = ((col + 1) & 2) === 0 ? n - 1 - f : f;
        if (!fijo[py][px] && k < q.bytes.length * 8) { m[py][px] = ((q.bytes[k >>> 3] >>> (7 - (k & 7))) & 1) === 1; k++; }
      }
    }
  }
  function mascara(i) { for (var fy = 0; fy < n; fy++) for (var fx = 0; fx < n; fx++) if (!fijo[fy][fx] && MASCARAS[i](fx, fy)) m[fy][fx] = !m[fy][fx]; }
  var mejor = 0; var menos = Infinity;
  for (var i = 0; i < 8; i++) { mascara(i); formato(i); var c = castigo(m); if (c < menos) { menos = c; mejor = i; } mascara(i); }
  mascara(mejor); formato(mejor);
  return m;
}

// El dibujo para un <path> de SVG: cada tira de cuadros negros, un rectangulo.
export function trazoQR(m) {
  var d = '';
  m.forEach(function (fila, y) {
    for (var x = 0; x < fila.length; x++) {
      if (!fila[x]) continue;
      var x0 = x; while (x + 1 < fila.length && fila[x + 1]) x++;
      d += 'M' + x0 + ' ' + y + 'h' + (x - x0 + 1) + 'v1H' + x0 + 'z';
    }
  });
  return d;
}
