// public/js/vistas/Resumen.js — el Resumen: «El titular».
//
// Maqueta aprobada por el dueño el 30-12-2026 (propuesta A, idea 1). Sin tarjetas: manda UNA
// cifra, la ganancia realizada, y su curva termina en ella; al lado, el capital en juego y la
// ganancia por vender (`porCobrar` en el codigo); debajo, por keko y destacados. Sus reglas:
//   - cada dato, una sola vez;
//   - una sola moneda a la vista, la del selector c | L; la otra, al pasar el raton (data-tip);
//   - lo pendiente solo ocupa sitio cuando existe: si no, un «Todo en orden» en la cabecera;
//   - al recorrer la curva, el titular dice lo que llevabas hasta esa fecha, sin cajas encima de
//     la grafica, y nada se mueve de sitio. Un clic abre ese tramo en el Historial.
//
// Toda la logica esta en core/tablero.js y core/curva.js (puros, con pruebas contra la base). El
// filtro de keko, los pendientes y la moneda se dibujan en la cabecera de la app (los huecos
// #cab-vista y #cab-acciones de app.js). Cada parte tiene su barrera: si una falla, las demas se
// ven. Si tu base guarda otra tasa del Lingo que la de Habbo.es, un aviso deja volver.

import { h, useState, useEffect, createPortal } from '../core/react.js';
import { API } from '../core/api.js';
import { fmtLg, fmtPct, fmtHace } from '../core/format.js';
import { filasHistorial } from '../core/historial.js';
import { tablero, cifraDoble, kekosDelResumen, kekoVigente, leerPreferencias, guardarPreferencias, textoPeriodo, fraseVariacion, TODOS, DORMIDO_DIAS, TOPE_DESTACADOS } from '../core/tablero.js';
import { Ico } from '../componentes/iconos.js';
import { NombreFurni } from '../componentes/base.js';
import { AvatarKeko } from '../componentes/BloquesKeko.js';
import { Curva } from '../componentes/Curva.js';
import { clavesSniper } from '../core/kekos.js';
import { Barrera, Dibujar } from '../componentes/Barrera.js';

var TASA_HABBO = 50;
var PERIODOS_UI = [['7', '7 d'], ['30', '30 d'], ['mes', 'Este mes'], ['todo', 'Todo']];

function almacen() { try { return window.localStorage; } catch (_) { return null; } }
function pl(n, uno, varios) { return n === 1 ? uno : varios; }
function entero(n) { return Number(n || 0).toLocaleString('es-CO'); }

// Una cifra de dinero en la moneda elegida; la otra sale en el globo al pasar el raton.
//   valor (creditos), mon: { tasa, moneda }, signo (+ / −), tono (verde o rojo segun el signo)
function Monto(props) {
  var c = cifraDoble(props.valor, { tasa: props.mon.tasa, moneda: props.mon.moneda, signo: props.signo });
  var tono = c.tono === 'neg' ? ' neg' : props.tono && c.tono ? ' ' + c.tono : '';
  return h('span', { className: 'rz-n' + tono, 'data-tip': c.secundaria.texto + ' ' + c.secundaria.unidad }, c.principal.texto, h('i', null, c.principal.unidad));
}
// Lo mismo, en una cadena: «+6,40 L» (para los globos y las etiquetas).
function textoMonto(valor, mon, signo) {
  var c = cifraDoble(valor, { tasa: mon.tasa, moneda: mon.moneda, signo: signo });
  return c.principal.texto + ' ' + c.principal.unidad;
}

function Pestanas(props) {
  return h('div', { className: 'rz-tabs', role: 'group', 'aria-label': props.nombre }, props.opciones.map(function (o) {
    return h('button', { key: o[0], 'aria-pressed': props.valor === o[0], 'data-tip': o[2] || null, onClick: function () { props.onElegir(o[0]); } }, o[1]);
  }));
}

// ── El titular: la cifra, su frase y su curva ──
// Aparte del resto (con su propio estado) para que recorrer la curva solo lo redibuje a el.
function Titular(props) {
  var sA = useState(null); var activo = sA[0]; var setActivo = sA[1];
  var real = props.realizado, curva = props.curva, mon = props.mon;
  var firma = [props.periodo, props.keko, curva.puntos.length].join('|');
  useEffect(function () { setActivo(null); }, [firma]);
  var p = activo !== null ? curva.puntos[activo] : null;

  var frase;
  if (real.ventas) {
    frase = [h('b', { key: 'v' }, entero(real.ventas)), pl(real.ventas, ' venta', ' ventas'),
      real.margen === null ? null : [' con un margen del ', h('b', { key: 'm' }, fmtPct(real.margen))],
      '. Te entraron ', h(Monto, { key: 'e', valor: real.entro, mon: mon }), '. ', props.comparacion];
  } else if (props.periodo === 'todo') frase = 'Cuando el Sniper o tú vendan algo, aquí verás crecer tu ganancia.';
  else frase = 'Sin ventas en este período. ' + props.comparacion;

  return h('div', null,
    h('div', { className: 'rz-cab' },
      // El rotulo cambia dentro del mismo hueco: los periodos no se corren.
      h('h2', { className: 'rz-rotulo' }, h('span', { className: p ? 'oculto' : '' }, 'Ganancia realizada'), p ? h('span', { className: 'encima' }, p.hastaTexto) : null),
      h(Pestanas, { nombre: 'Período', opciones: PERIODOS_UI, valor: props.periodo, onElegir: props.onPeriodo })),
    h('div', { className: 'rz-hero' }, h(Monto, { valor: p ? p.acumulado : real.ganancia, mon: mon, signo: true, tono: true })),
    h('div', { className: 'rz-frase' }, h('p', { className: p ? 'oculto' : '' }, frase),
      p ? h('p', { className: 'encima', role: 'status' }, p.ventas
        ? [p.tramo + ': ', h('b', { key: 'g' }, h(Monto, { valor: p.ganancia, mon: mon, signo: true, tono: true })), ' en ', h('b', { key: 'n' }, entero(p.ventas)), pl(p.ventas, ' venta', ' ventas') + (p.porAsignar ? ' y ' + p.porAsignar + ' por asignar' : '') + '.']
        : p.porAsignar ? p.tramo + ': ' + p.porAsignar + pl(p.porAsignar, ' venta por asignar.', ' ventas por asignar.')
        : p.tramo + ' no hubo ventas.') : null),
    real.ventas ? h(Curva, { puntos: curva.puntos, por: curva.por, inicio: curva.inicio, ahora: props.ahora, activo: p ? activo : null, onActivo: setActivo, onAbrir: props.onAbrir,
      etiqueta: 'Ganancia acumulada: ' + textoMonto(real.ganancia, mon, true),
      aUnidad: function (cr) { return mon.moneda === 'L' ? cr / mon.tasa : cr; },
      textoEje: function (v) { return v.toLocaleString('es-CO', { maximumFractionDigits: 2 }) + (mon.moneda === 'L' ? ' L' : ' c'); } }) : null);
}

export function ResumenView(props) {
  var sP = useState(function () { return leerPreferencias(almacen()); }); var pref = sP[0]; var setPref = sP[1];
  var sA = useState(Date.now()); var ahora = sA[0]; var setAhora = sA[1];
  // Los huecos de la cabecera ya existen cuando esta vista se monta: se buscan una vez.
  var sH = useState(null); var huecos = sH[0]; var setHuecos = sH[1];
  useEffect(function () { setHuecos({ vista: document.getElementById('cab-vista'), acciones: document.getElementById('cab-acciones') }); }, []);
  // Al minuto: lo que caduca hoy y los periodos se mueven solos.
  useEffect(function () { var t = setInterval(function () { setAhora(Date.now()); }, 60000); return function () { clearInterval(t); }; }, []);
  useEffect(function () { guardarPreferencias(almacen(), pref); }, [pref.keko, pref.periodo, pref.moneda, pref.destacados]);
  function cambiar(parche) { setPref(function (p) { return Object.assign({}, p, parche); }); }

  var r = props.resumen || {};
  var tasa = Number(r.tasa) > 0 ? Number(r.tasa) : TASA_HABBO;
  var compras = props.compras || [];
  var listaKekos = props.kekos && props.kekos.disponible ? props.kekos.kekos || [] : [];
  var porAsignar = props.porAsignar && props.porAsignar.disponible ? props.porAsignar.ventas || [] : [];
  var chips = kekosDelResumen(compras, listaKekos);
  var keko = kekoVigente(pref.keko, chips);
  var filas = filasHistorial(compras, porAsignar, props.furnis || []);
  // En un keko manual la app no sigue la caducidad (v2.1.0): tampoco en los avisos.
  var sniper = clavesSniper(props.kekos && props.kekos.disponible ? props.kekos.kekos || [] : null);
  var t = tablero({ compras: compras, filas: filas, kekos: listaKekos, sniper: sniper, auditoria: props.auditoria, porAsignar: props.porAsignar, fantasmas: props.fantasmas },
    { keko: keko, periodo: pref.periodo }, ahora);
  var tp = textoPeriodo(pref.periodo, ahora);
  var mon = { tasa: tasa, moneda: pref.moneda };

  // El nombre de un keko a partir de su clave (la Auditoria lo pide con su nombre).
  var elegido = keko === TODOS ? null : chips.find(function (x) { return x.clave === keko; });
  function nombreDe(clave) {
    var k = clave === undefined || clave === null || clave === TODOS ? null : chips.find(function (x) { return x.clave === clave; });
    return k ? k.nombre : null;
  }
  // Adonde lleva cada clic: el destino de core/tablero.js con el keko del filtro.
  function ir(destino) {
    if (!destino || !props.onIr) return;
    var d = Object.assign({}, destino);
    if (d.keko !== undefined && d.keko !== null) d.keko = nombreDe(d.keko) || d.keko;
    if (d.vista === 'historial') d = Object.assign({ rango: pref.periodo, kekos: keko === TODOS ? [] : [keko] }, d);
    props.onIr(d);
  }
  var conKeko = keko === TODOS ? {} : { keko: keko };

  function volverATasaHabbo() {
    API.put('/api/config/tasa', { tasa_lingo: TASA_HABBO }).then(function (x) { if (x) props.onCambio('Tasa del Lingo: ' + TASA_HABBO + ' c, la de Habbo.es'); });
  }

  function parte(nombre, dibujar) {
    return h(Barrera, { key: nombre, tipo: 'tarjeta', etiqueta: '«' + nombre + '»', donde: 'Resumen › ' + nombre, onVerErrores: props.onVerErrores },
      h(Dibujar, { dibujar: dibujar }));
  }

  // ── En la cabecera de la app: el keko que miras; lo pendiente y la moneda ──
  function filtro() {
    if (!elegido) return null;
    return h('button', { className: 'cab-filtro', onClick: function () { cambiar({ keko: TODOS }); }, 'aria-label': 'Ver todos los kekos', 'data-tip': 'Ver todos los kekos' },
      h(AvatarKeko, { keko: { nombre: elegido.nombre || '', origen: elegido.origen }, tam: 24 }), h('b', null, elegido.clave ? elegido.nombre : 'Sin keko'), h(Ico, { name: 'x', size: 12, sw: 2.2 }));
  }
  function acciones() {
    var n = t.atencion.length;
    return h('div', { className: 'cab-resumen' },
      n ? h('span', { className: 'cab-estado hay' }, h('i', { className: 'rz-punto ambar' }), n + pl(n, ' pendiente', ' pendientes'))
        : h('span', { className: 'cab-estado', 'data-tip': 'Nada por revisar, asignar ni retirar, y nada publicado deja pérdida.' }, h(Ico, { name: 'check', size: 15 }), 'Todo en orden'),
      h('div', { className: 'segmento cab-moneda', role: 'group', 'aria-label': 'Moneda', 'data-tip': '1 L = ' + fmtLg(tasa) + ' c' },
        h('button', { className: pref.moneda === 'cr' ? 'activo' : '', 'aria-pressed': pref.moneda === 'cr', 'aria-label': 'Créditos', onClick: function () { cambiar({ moneda: 'cr' }); } }, 'c'),
        h('button', { className: pref.moneda === 'L' ? 'activo' : '', 'aria-pressed': pref.moneda === 'L', 'aria-label': 'Lingos', onClick: function () { cambiar({ moneda: 'L' }); } }, 'L')));
  }

  // ── Lo pendiente: solo si hay algo ──
  function avisos() {
    if (!t.atencion.length) return null;
    return h('div', { className: 'rz-avisos' }, t.atencion.map(function (a) {
      var quien = keko === TODOS ? (a.kekos || []).map(function (k) { return k; }).join(', ') : '';
      var detalle = a.detalle + (a.dinero !== undefined ? ' · ' + textoMonto(a.dinero, mon, a.signo) : '');
      return h('button', { key: a.tipo, onClick: function () { ir(a.destino); }, 'data-tip': detalle, 'aria-label': a.titulo + (quien ? ', ' + quien : '') + '. ' + detalle },
        h('i', { className: 'rz-punto ' + a.tono }), a.titulo, quien ? h('span', null, quien) : null);
    }));
  }

  // ── Capital en juego y ganancia por vender ──
  function capital() {
    var c = t.capital, dorm = t.destacados.dormido.lotes.length;
    var partes = [['revisar', 'Por revisar', 'var(--yellow)', { vista: 'inventario', filtro: 'comprado' }], ['mano', 'En mano', 'var(--mano)', { vista: 'inventario', filtro: 'comprado' }],
      ['publicado', 'Publicado', 'var(--purple)', { vista: 'mercadillo' }]].filter(function (x) { return x[0] !== 'revisar' || c.revisar.unidades; });
    return h('div', null,
      h('h3', null, 'Capital en juego'),
      h('div', { className: 'rz-g2' }, h(Monto, { valor: c.total.costo, mon: mon })),
      c.total.unidades ? [
        h('div', { key: 'b', className: 'rz-banda', 'aria-hidden': true }, partes.map(function (x) { return c[x[0]].costo > 0 ? h('i', { key: x[0], style: { flexGrow: c[x[0]].costo, background: x[2] } }) : null; })),
        h('div', { key: 'l', className: 'rz-ley' }, partes.map(function (x) {
          return h('button', { key: x[0], onClick: function () { ir(Object.assign({}, x[3], conKeko)); } },
            h('i', { style: { background: x[2] } }), h('span', null, x[1], h('small', null, entero(c[x[0]].unidades) + ' und')), h('b', null, h(Monto, { valor: c[x[0]].costo, mon: mon })));
        })),
        dorm ? h('p', { key: 'd' }, h('button', { className: 'rz-enlace', onClick: function () { cambiar({ destacados: 'dormido' }); }, 'data-tip': textoMonto(t.destacados.dormido.costo, mon) + ' quietos: verlos en Destacados' },
          'En mano, ' + dorm + ' de ' + c.mano.lotes + pl(c.mano.lotes, ' lote ', ' lotes ') + pl(dorm, 'lleva ', 'llevan ') + DORMIDO_DIAS + ' días o más.')) : null]
        : h('p', null, 'Cuando registres una compra (o llegue una del Sniper), aquí verás dónde está tu dinero.'));
  }
  function porVender() {
    var pc = t.porCobrar;
    return h('div', null,
      h('h3', null, 'Ganancia por vender'),
      h('div', { className: 'rz-g2' }, h(Monto, { valor: pc.ganancia, mon: mon, signo: true, tono: true })),
      h('p', null, pc.lotes ? 'Lo que ganas si se vende todo lo publicado, un ' + fmtPct(pc.margen) + ' sobre lo que costó.' : 'Nada publicado: la ganancia aparece al publicar.'));
  }

  // ── Por keko: un clic en una fila filtra todo ──
  function porKeko() {
    return h('section', null,
      h('div', { className: 'rz-tit' }, h('h2', null, 'Por keko')),
      t.porKeko.length ? [
        h('div', { key: 'c', className: 'rz-fila kf cabe', 'aria-hidden': true }, h('span'), h('span', null, 'Capital'), h('span', null, 'Por vender'), h('span', { 'data-tip': tp.titulo }, 'Realizada')),
        t.porKeko.map(function (f) {
          var sel = keko === f.clave;
          var sub = f.origen === 'sniper' ? 'Sniper · ' + (f.inventario_en ? fmtHace(f.inventario_en) : 'sin inventario') : f.origen === 'sin' ? 'Lotes sin keko' : 'Manual';
          return h('button', { key: f.clave || '(sin)', className: 'rz-fila kf' + (sel ? ' on' : ''), 'aria-pressed': sel, onClick: function () { cambiar({ keko: sel ? TODOS : f.clave }); } },
            h('span', { className: 'rz-quien' }, h(AvatarKeko, { keko: { nombre: f.nombre || '', origen: f.origen }, tam: 36 }),
              h('span', null, h('b', null, f.clave ? f.nombre : 'Sin keko'), h('small', null, sub))),
            h('span', null, h(Monto, { valor: f.capital, mon: mon })), h('span', null, h(Monto, { valor: f.porCobrar, mon: mon, signo: true })), h('span', null, h(Monto, { valor: f.realizada, mon: mon, signo: true })));
        })]
        : h('p', { className: 'rz-nada' }, 'Conecta un Sniper o registra una compra: cada keko tendrá aquí su fila.'));
  }

  // ── Destacados ──
  // El numero de la derecha es siempre el que ordena la lista: en «Más vendidos», las unidades
  // (la ganancia va en el subtitulo); en «Mejores furnis», la ganancia (alli, las ventas).
  function destacados() {
    var d = t.destacados, cual = pref.destacados, lista, vacio;
    var kekosTexto = function (ks) { return ks.map(function (k) { return k || 'sin keko'; }).join(', '); };
    if (cual === 'vendidos') {
      vacio = 'Sin ventas en este período.';
      lista = d.vendidos.map(function (g) {
        return { clave: 'v' + g.furni_id, furni: g, ltds: [], sub: kekosTexto(g.kekos) + ' · ' + textoMonto(g.valor, mon, true), und: g.unidades, tip: 'Ganancia: ' + cifraDoble(g.valor, { tasa: tasa, signo: true }).titulo,
          abrir: function () { ir({ vista: 'historial', q: g.nombre }); } };
      });
    } else if (cual === 'mejores') {
      vacio = 'Ningún furni dejó ganancia en este período.';
      lista = d.mejores.map(function (g) {
        return { clave: 'm' + g.furni_id, furni: g, ltds: [], sub: kekosTexto(g.kekos) + ' · ' + entero(g.ventas) + pl(g.ventas, ' venta', ' ventas') + (g.unidades !== g.ventas ? ' · ' + entero(g.unidades) + ' und' : ''), valor: g.valor, signo: true,
          abrir: function () { ir({ vista: 'historial', q: g.nombre }); } };
      });
    } else if (cual === 'dormido') {
      vacio = 'Nada lleva ' + DORMIDO_DIAS + ' días o más en mano: tu stock se mueve.';
      lista = d.dormido.lotes.map(function (x) {
        var l = x.lote;
        return { clave: 'd' + l.id, furni: l, ltds: l.numero_ltd ? [l.numero_ltd] : [], sub: (l.keko || 'sin keko') + ' · ' + l.cantidad + ' und · ' + x.dias + ' días', valor: Number(l.costo_total_cr) || 0,
          abrir: function () { ir({ vista: 'inventario', filtro: 'comprado', keko: l.keko || null, lotes: [l.id] }); } };
      });
    } else {
      vacio = 'Nada publicado todavía.';
      lista = d.cobrar.map(function (g) {
        return { clave: 'c' + g.furni_id, furni: g, ltds: g.ltds, sub: kekosTexto(g.kekos) + ' · ' + entero(g.unidades) + ' und', valor: g.valor, signo: true,
          abrir: function () { if (props.onVerFurni) props.onVerFurni(g.furni_id); } };
      });
    }
    return h('section', null,
      h('div', { className: 'rz-tit' }, h('h2', null, 'Destacados'),
        h(Pestanas, { nombre: 'Lista', valor: cual, onElegir: function (x) { cambiar({ destacados: x }); }, opciones: [['cobrar', 'Más por vender', 'Lo publicado que más ganancia te dejaría'],
          ['vendidos', 'Más vendidos', 'Por unidades vendidas · ' + tp.titulo], ['mejores', 'Mejores furnis', 'Por la ganancia que te dejaron · ' + tp.titulo], ['dormido', 'Capital dormido', 'Lo que lleva ' + DORMIDO_DIAS + ' días o más en mano']] })),
      lista.length ? lista.slice(0, TOPE_DESTACADOS).map(function (x) {
        return h('button', { key: x.clave, className: 'rz-fila ff', onClick: x.abrir }, h(NombreFurni, { furni: x.furni, ltds: x.ltds, size: 38, sub: x.sub }), h('span', null,
          x.und ? h('span', { className: 'rz-n', 'data-tip': x.tip }, entero(x.und), h('i', null, 'und')) : h(Monto, { valor: x.valor, mon: mon, signo: x.signo })));
      }) : h('p', { className: 'rz-nada' }, vacio));
  }

  return h('div', { className: 'contenedor fade-in rz' + (elegido ? ' filtrado' : '') },
    huecos && huecos.vista ? createPortal(parte('El filtro de keko', filtro), huecos.vista) : null,
    huecos && huecos.acciones ? createPortal(parte('La moneda', acciones), huecos.acciones) : null,
    tasa !== TASA_HABBO ? h('div', { className: 'aviso aviso-ambar rz-aviso-tasa' },
      h('span', { style: { flex: 1, minWidth: 200 } }, 'Tienes guardada una tasa de ' + fmtLg(tasa) + ' c por L y los cálculos la usan; en Habbo.es 1 L = ' + TASA_HABBO + ' c.'),
      h('button', { className: 'btn btn-chico', onClick: volverATasaHabbo }, 'Usar ' + TASA_HABBO + ' c')) : null,
    parte('Pendientes', avisos),
    h('div', { className: 'rz-top' },
      parte('Ganancia realizada', function () {
        return h(Titular, { realizado: t.realizado, curva: t.curva, mon: mon, periodo: pref.periodo, keko: keko, ahora: ahora, comparacion: fraseVariacion(t.variacion, tp.comparado),
          onPeriodo: function (x) { cambiar({ periodo: x }); }, onAbrir: function (p) { ir({ vista: 'historial', periodo: { desde: p.desde, hasta: p.hasta } }); } });
      }),
      h('aside', { className: 'rz-lado' }, parte('Capital en juego', capital), parte('Ganancia por vender', porVender))),
    h('div', { className: 'rz-listas' }, parte('Por keko', porKeko), parte('Destacados', destacados)));
}
