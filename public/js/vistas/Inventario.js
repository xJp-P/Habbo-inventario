// public/js/vistas/Inventario.js — tus lotes comprados (tabla `compras`; la hoja
// "Mercadillo" del Excel).
//
// Ciclo de un lote: Comprado -> Publicado (en el mercadillo de Habbo; lleva candado y su
// precio de lista) -> Vendido, o de vuelta a Comprado si se retira. Lo publica el Sniper
// (y lo recupera el Sniper) o lo publicas tu con el boton "Publicar" (todas las unidades
// en mano del furni) y lo retiras tu con "Retirar" en su fila. Lo publicado no se edita
// ni se borra: se registra su venta con "Vendido" cuando se vende.
//
// Pestanas: Comprado (en mano), Publicado y Vendido. Un lote vive en una sola: lo
// publicado no aparece en Comprado.
//
// Lo que esta en mano (Comprado) no tiene precio ni ganancia: solo cuantos y lo que
// costaron. El precio aparece al publicar (precio de lista) o al vender (lo que entro), asi
// que el precio, la ganancia y el % ROI solo existen en Publicado y Vendido.
//
// Rehecha el 30-12-2026 con los cinco pulidos de la maqueta que aprobo el dueño (sin cambiar la
// estructura). Las columnas son las de toda la app (core/columnas.js); el detalle y los textos de los
// avisos salen de core/inventario.js.
//   1 Barra: buscar, las pestañas (con cuantos lotes; sus totales, en el globo) y «Abrir todo» en
//     una linea que no se va al bajar (--alto-barra: las cabeceras de los kekos y los titulos se
//     fijan debajo). «Venta» y «+ Compra» van en la cabecera de la app (portal a #cab-acciones).
//   2 Avisos: en una linea, las compras del Sniper «por revisar» («Revisar» abre la lista y
//     «Confirmar» las pasa a en mano; se recuerda si la dejaste abierta) y las ofertas caducadas.
//   3 Tabla: sin «Estado» (repetia la pestaña); en su lugar, los dias en mano, la caducidad o
//     cuando se vendio y quien la registro. Una linea por lote: solo lo raro lleva nota. Los
//     lingos, en globos. Cada fila cuadra (lo que entra − lo que costo = la ganancia). Con poco
//     ancho se van columnas, en vez de deslizar de lado, y las dice el detalle.
//   4 Detalle: solo lo que la fila no dice, en una linea (.md, como en Mercadillo e Historial).
//   5 Botones: el texto siempre a la vista; el fondo sale al pasar por la fila.
//
// Debajo, los lotes en un bloque por keko (v1.6.0, componentes/BloquesKeko.js): primero
// los kekos manuales, luego los de los Snipers (cada grupo del mas antiguo al mas nuevo) y
// al final lo que no tiene keko. Ningun bloque se pliega ni se recorta. Cada bloque dice
// cuanto hay en ese keko en la pestana, y «Publicar» de una fila solo toma unidades de su
// keko (migracion 20261014000000). Clic en un lote: su detalle. Desde la v1.8.0, la
// cabecera de cada bloque es el encabezado C (dona, capsula, globo y barra de colores).
//
// Agrupado por furni (v1.8.0; maqueta del 02-10-2026, decisiones 1-5 y 7), en las tres
// pestañas: dentro de cada bloque, una fila por furni con sus totales (core/grupos.js). Un
// furni con un solo lote se ve como antes. Clic en la fila (o en su flecha): se despliega
// con la curva del acordeon y sus lotes entran en cascada, colgando de una rama, en el orden
// en que la base los toma (Comprado y Publicado del mas antiguo al mas nuevo, con «1º en
// salir»; Vendido, la ultima venta arriba). En Comprado, la franja de precios de compra
// (cada punto es un lote: al pasar el raton se ilumina su fila, y al reves). «Abrir todo /
// Cerrar todo» en la barra; al buscar, los furnis que coinciden se abren solos; los que
// dejas abiertos se recuerdan en este equipo. Botones (decision 4): en la fila del furni,
// «Publicar todo» y «Vender» (Comprado; las unidades en mano de ese keko, de la mas antigua
// a la mas nueva) o «Vendido» y «Retirar» (Publicado; como en el Mercadillo, con la pregunta
// del Sniper); en cada lote, «Publicar» publica SOLO ese lote (o una parte: se divide).
//
// Ventas del Sniper (v1.7.0, migracion 20261015000000; diseño elegido en la maqueta):
//   - en Vendido, cada venta dice cuando fue (con la hora, si se guardo) y si la registro el
//     Sniper o tu; el detalle dice que Sniper;
//   - la pestaña «Por asignar» (azul, solo con la migracion) lista las ventas que el Sniper
//     envio y la base no pudo casar con un lote, con el motivo: «Asignar a un lote…» o
//     «Descartar». Son excepcionales: por eso viven en su pestaña y no arriba.
//
// Desde el Historial de ventas (v1.9.0), «Ver en el Inventario» abre Vendido con ese lote
// abierto (y su furni desplegado), y lo ilumina un momento.
//
// Lo que vuelve del Mercadillo (v1.10.0; maqueta del 08-10-2026, decisiones 1, 2 y 7): una
// oferta caduca a los 7 dias (core/caducidad.js). En Publicado, cada lote dice cuanto le
// queda («en 23 h») o, en ambar, «Caducada» (desde cuando, en el globo); lo
// caducado del Sniper ya se puede «Retirar» (lo tuyo, siempre). Desde el aviso de lo que
// volvio solo («Ver»), se abre Comprado de ese keko con esos lotes iluminados.
//
// Furnis fantasma de antes de la 1.10.0 (v1.10.1): en Publicado, el aviso ambar de arriba (lo
// arma app.js) y la etiqueta gris punteada «Fantasma» en esos lotes («N fantasma» en su furni).
//
// Kekos manuales (v2.1.0, maqueta del 19-10-2026): en Publicado, lo de un keko que no es de
// ningun Sniper no lleva caducidad (su columna es «Publicado»: hace cuanto) y su
// precio se cambia con el lapiz, en la fila del furni (props.onCambiarPrecioFurni) o en cada
// lote (props.onCambiarPrecio). En un keko con Sniper y sin keko, todo como antes.

import { h, useState, useMemo, useEffect, createPortal } from '../core/react.js';
import { API } from '../core/api.js';
import { fmtCr, fmtLg, fmtRoi, fmtSigno, tonoDe, redondo1, fmtD, fmtHace } from '../core/format.js';
import { normalizar, _submitGuard } from '../core/ui.js';
import { Ico } from '../componentes/iconos.js';
import { NombreFurni, IconoFurni, EtiquetaLtd, Confirmar, AYUDA_PUBLICADO, AYUDA_PUBLICADO_MANUAL, AYUDA_CADUCADA } from '../componentes/base.js';
import { restante, caducada, caducadaVisible, retirable, unidadesCaducadas, textoTiempo, pronto, vence, DIAS_CADUCIDAD } from '../core/caducidad.js';
import { BloqueKeko, IndiceKekos, KekosVacios, Columnas, Titulos, useEscalon, nombreBloque, AvatarKeko } from '../componentes/BloquesKeko.js';
import { Barrera, Dibujar } from '../componentes/Barrera.js';
import { agruparPorKeko, claveKeko, clavesSniper, enKekoManual } from '../core/kekos.js';
import { calcularComision } from '../core/comision.js';
import { ventaDelSniper, horaDe, diaDe, nombreVentaPendiente } from '../core/ventas.js';
import { ventaCuLote, composicionLotes, agruparPorFurni, franjaPrecios, claveGrupo, leerAbiertos, guardarAbiertos, alternarAbierto } from '../core/grupos.js';
import { columnasDe, anchosDe, minimosDe, ocultasDe, ultimoEscalon, claseDe } from '../core/columnas.js';
import { ORIGEN_LOTE, detalleLote, avisoCaducadas, diasDeGrupo, textoDias, totalPestana } from '../core/inventario.js';
import { diasEnMano, enLingos } from '../core/tablero.js';
import { diaCorto, diaYHora, hoyDe, llevaAnio } from '../core/historial.js';
import { EtiquetaFantasma } from '../componentes/Fantasmas.js';
import { unidadesFantasma } from '../core/fantasmas.js';

// Un furni que llego del Sniper sin revisar: cuantas, a cuanto, cuando y desde que VPS.
// "Confirmar" lo pasa a en mano (sin precio: el precio se pone al publicar o al vender).
function FilaHuerfana(props) {
  var g = props.grupo;
  var f = g.furni;
  var sEnv = useState(false); var enviando = sEnv[0]; var setEnviando = sEnv[1];
  var costoU = g.unidades ? g.costo_cr / g.unidades : 0;

  function confirmar() {
    _submitGuard(enviando, setEnviando, function () {
      return API.post('/api/pendientes/activar', { furni_id: f.id })
        .then(function (r) { if (r) props.onActivado(f.nombre + ': ' + g.unidades + ' und pasaron a tu stock en mano'); });
    });
  }

  return h('div', { className: 'huerfana-fila' },
    h('div', { style: { flex: 1, minWidth: 0 } },
      h(NombreFurni, { furni: f, ltds: g.lotes.filter(function (l) { return l.numero_ltd; }).map(function (l) { return l.numero_ltd; }), sub: h('span', null,
        g.unidades + ' und · pagaste ' + fmtLg(costoU) + ' c/u · ' + fmtCr(g.costo_cr) + ' c en total · ' + fmtHace(g.recibido_en) + (g.instancias.length ? ' · ' + g.instancias.join(', ') : ''),
        f.nuevo ? h('span', { className: 'tag tag-azul', style: { marginLeft: 8 } }, 'Furni nuevo') : null) })),
    h('button', { className: 'btn btn-verde', onClick: confirmar, disabled: enviando, title: 'Pasa estas unidades a Comprado (en mano)' },
      h(Ico, { name: 'check', size: 14, sw: 2.4 }), 'Confirmar'));
}

var FILTROS = [['comprado', 'Comprado'], ['publicado', 'Publicado'], ['vendido', 'Vendido']];
var VACIOS = { comprado: 'Sin nada en mano: ', publicado: 'Sin nada publicado: ', vendido: 'Sin ventas: ' };

function plu(n, uno, varios) { return fmtCr(n) + ' ' + (n === 1 ? uno : varios); }
function sumar(lotes, campo) { return lotes.reduce(function (s, l) { return s + (l[campo] || 0); }, 0); }

// ── Los avisos: una linea; lo que falta por confirmar se abre debajo ──
// Si la lista quedo abierta (preferencia de este equipo).
var CLAVE_ACORDEON = 'hbi.sniper-abierto';
function leerAcordeon() { try { return window.localStorage.getItem(CLAVE_ACORDEON) === '1'; } catch (_) { return false; } }
function guardarAcordeon(v) { try { window.localStorage.setItem(CLAVE_ACORDEON, v ? '1' : '0'); } catch (_) { /* sin almacenamiento */ } }

function Avisos(props) {
  var grupos = props.pendientes, cad = props.caducadas;
  var sA = useState(leerAcordeon); var abierto = sA[0]; var setAbierto = sA[1];
  if (!grupos.length && !cad) return null;
  function alternar() { setAbierto(!abierto); guardarAcordeon(!abierto); }
  return h('div', { className: 'iv-avisos' },
    h('div', { className: 'iv-av-linea' },
      grupos.length ? h('button', { type: 'button', className: 'iv-av', 'aria-expanded': abierto, onClick: alternar,
          'data-tip': 'Confírmalas para pasarlas a tu stock en mano. Si el Sniper las publica, pasan solas a Publicado' },
        h('i', { className: 'rz-punto ambar' }), h('b', null, plu(grupos.length, 'furni', 'furnis') + ' del Sniper por revisar'),
        h('span', { className: 'iv-tenue' }, fmtCr(sumar(grupos, 'unidades')) + ' und · ' + fmtCr(sumar(grupos, 'costo_cr')) + ' c'),
        h('span', { className: 'iv-av-ver' }, abierto ? 'Ocultar' : 'Revisar', h('span', { className: 'chevron' + (abierto ? ' abierto' : '') }, h(Ico, { name: 'chevdown', size: 13 })))) : null,
      cad ? h('span', { className: 'iv-av quieto', tabIndex: 0, 'data-tip': 'Las ofertas duran ' + DIAS_CADUCIDAD + ' días. Cuando una caduca, el furni vuelve a tu inventario de Habbo; la pestaña «Expirado» de Habbo es solo un aviso y no hace falta tocarla. Lo que está sin keko, retíralo aquí' },
        h('i', { className: 'rz-punto ambar' }), h('b', null, cad.texto), h('span', { className: 'iv-tenue' }, cad.nota)) : null),
    grupos.length ? h('div', { className: 'acordeon' + (abierto ? ' abierto' : ''), 'aria-hidden': !abierto, inert: abierto ? undefined : '' },
      h('div', { className: 'acordeon-in' }, grupos.map(function (g) { return h(FilaHuerfana, { key: g.furni.id, grupo: g, onActivado: props.onActivado }); }))) : null);
}

// ── Las celdas ──
// Van con su clave: `cols` (core/columnas.js) dice cuales se ven y en que orden, tambien con poco
// ancho. Las de un lote y las de un furni con varios lotes, en las mismas columnas.
function celda(clave, contenido, tip, clase) {
  return h('td', { key: clave, className: claseDe(clave) + (clase ? ' ' + clase : ''), 'data-tip': tip || null }, contenido);
}
function enOrden(cols, celdas) { return cols.map(function (c) { return celdas[c.clave]; }); }

// El precio de lista de lo publicado: en un keko manual se cambia con un clic (v2.1.0); si no,
// con su candado.
function PrecioLista(props) {
  var largo = props.texto.length > 11 ? ' largo' : '';   // «12.990–13.450»
  if (props.onCambiar) {
    return h('button', { type: 'button', className: 'precio-ed mono' + largo, title: props.titulo, onClick: function (e) { e.stopPropagation(); props.onCambiar(); } },
      h('span', { className: 'lapiz' }, h(Ico, { name: 'edit', size: 12, sw: 2.2 })), props.texto);
  }
  return h('span', { className: 'precio-fijo' + largo }, h(Ico, { name: 'lock', size: 11, sw: 2.2 }), props.texto);
}
function textoListas(listas) { return fmtLg(listas[0]) + (listas.length > 1 ? '–' + fmtLg(listas[listas.length - 1]) : ''); }

function Dias(props) { return props.dias === null ? h('span', { className: 'tenue' }, 'sin fecha') : textoDias(props.dias); }

// Cuanto le queda a la oferta de un lote (o, en un keko manual, hace cuanto lo publicaste).
// `varios`: es la de un furni con varios lotes; `caducadas`: cuantas de sus unidades caducaron.
function CeldaOferta(props) {
  var l = props.lote, ahora = props.ahora;
  if (props.manual) {
    return h('span', { className: 'caducidad', 'data-tip': l.publicado_en ? (props.varios ? 'El más antiguo lo publicaste el ' : 'Lo publicaste el ') + diaYHora(Date.parse(l.publicado_en)) + '. En tus kekos manuales la app no sigue la caducidad' : null },
      l.publicado_en ? fmtHace(l.publicado_en).replace('hace un momento', 'ahora mismo') : 'sin fecha');
  }
  var queda = restante(l, ahora);
  if (props.caducadas || caducada(l, ahora)) {
    return h('span', { className: 'iv-caduca', 'data-tip': (queda !== null && queda <= 0 ? 'Caducó hace ' + textoTiempo(queda) + '. ' : '') + AYUDA_CADUCADA },
      props.caducadas ? plu(props.caducadas, 'caducada', 'caducadas') : 'Caducada');
  }
  return h('span', { className: 'caducidad' + (pronto(queda) ? ' pronto' : ''), 'data-tip': 'Caduca el ' + diaYHora(vence(l)) + (props.varios ? ' (la más próxima)' : '') }, 'en ' + textoTiempo(queda));
}

// Quien registro la venta: el Sniper, tu, o los dos (un furni con ventas de cada uno).
var ORIGEN_VENTA = { s: ['Sniper', 'La registró el Sniper'], m: ['Manual', 'La registraste tú'], a: ['Ambos', 'Unas las registró el Sniper y otras tú'] };
function quienVendio(lotes) {
  var n = lotes.filter(ventaDelSniper).length;
  return n === lotes.length ? 's' : n ? 'a' : 'm';
}
function Origen(props) {
  return h('span', { className: 'h-origen', 'data-tip': ORIGEN_VENTA[props.quien][1] }, h('i', { className: props.quien }), props.children || ORIGEN_VENTA[props.quien][0]);
}
function Vendida(props) {
  var l = props.lote, ahora = props.ahora, d = l.vendido_en ? diaDe(l.vendido_en) : l.fecha_venta;
  if (!d) return h('span', { className: 'tenue' }, 'sin fecha');
  // Con el año (de hace mas de 11 meses), la hora pasa al globo: las dos no caben.
  var vieja = llevaAnio(d, ahora);
  return h('span', { className: 'iv-vendida', 'data-tip': vieja && l.vendido_en ? 'A las ' + horaDe(l.vendido_en) : null }, d === hoyDe(ahora) ? 'Hoy' : diaCorto(d, ahora),
    l.vendido_en && !vieja ? h('span', { className: 'h-hora' }, horaDe(l.vendido_en)) : null);
}

// x: { dentro, primero, angosta, ocultas, ahora, tasa, enManual, fantasma, precio, botones }.
function celdasLote(l, x) {
  var publicado = l.estado === 'publicado', angosta = x.angosta, g = l.ganancia_cr;
  var compraEnLingos = l.moneda_compra === 'lingos', cadaUna = l.cantidad > 1 ? ' por unidad' : '';
  var ventaEnLingos = l.estado === 'vendido' && l.moneda_venta_real === 'lingos';
  var pago = compraEnLingos ? 'Lo pagaste con ' + fmtLg(l.precio_compra) + ' L' + cadaUna : null;
  var cobro = ventaEnLingos ? 'Te lo pagaron con ' + fmtLg(l.precio_venta_real) + ' L' + cadaUna : null;
  var quien = l.estado === 'vendido' ? quienVendio([l]) : null;
  var nombre;
  if (x.dentro) {
    // Dentro de su furni, el nombre ya esta arriba: la fecha del lote.
    nombre = h('div', { className: 'iv-lote' }, h('b', null, l.fecha_compra ? 'Lote del ' + diaCorto(l.fecha_compra, x.ahora) : 'Lote sin fecha'),
      l.numero_ltd ? h(EtiquetaLtd, { numero: l.numero_ltd }) : null,
      x.primero ? h('span', { className: 'primero', 'data-tip': '«Publicar todo» empieza por este lote: es el más antiguo que tienes en mano' }, angosta ? '1º' : '1º en salir') : null,
      h('span', { className: 'iv-tenue' }, compraEnLingos ? 'pagado con ' + fmtLg(l.precio_compra) + ' L' : ORIGEN_LOTE[l.fuente] || l.fuente));
  } else {
    // Solo lo raro lleva nota.
    var nota = [pago, cobro, publicado && !x.enManual && l.publicado_por === 'manual' ? 'Lo publicaste tú' : null,
      publicado && angosta ? 'costó ' + fmtCr(l.costo_total_cr) + ' c' : null].filter(Boolean);
    nombre = h(NombreFurni, { furni: l, sub: nota.length ? nota.join(' · ') : null });
  }
  return {
    num: h('td', { key: 'num', className: 'mono' + (x.dentro ? ' rama' : ''), style: { color: l.pendiente ? 'var(--yellow)' : 'var(--text3)' } }, l.id),
    furni: h('td', { key: 'furni' }, x.fantasma ? h('div', { className: 'iv-con-tag' }, nombre, h(EtiquetaFantasma, {})) : nombre),
    cant: celda('cant', l.cantidad, null, l.cantidad === 1 ? 'tenue' : 'h-varias'),
    cu: celda('cu', fmtLg(l.precio_compra_cr), pago || enLingos(l.precio_compra_cr, x.tasa)),
    costo: celda('costo', fmtCr(l.costo_total_cr), enLingos(l.costo_total_cr, x.tasa)),
    mano: celda('mano', l.pendiente ? h('span', { className: 'tag tag-ambar' }, 'Por revisar') : h(Dias, { dias: diasEnMano(l, x.ahora) }),
      l.pendiente ? 'Llegó del Sniper ' + fmtHace(l.creado_en) + ' y falta confirmarlo' : l.fecha_compra ? 'Comprado el ' + fmtD(l.fecha_compra) : null, 'iv-dias'),
    lista: celda('lista', x.precio),
    entraria: celda('entraria', fmtCr(l.precio_neto_cr * l.cantidad), enLingos(l.precio_neto_cr * l.cantidad, x.tasa) + (l.cantidad > 1 ? ' · ' + fmtLg(l.precio_neto_cr) + ' c/u' : '')),
    venta: celda('venta', fmtLg(ventaCuLote(l)), cobro || enLingos(ventaCuLote(l), x.tasa) + (l.comision_pagada_cr ? ' · lo que pagó el comprador' : '')),
    entro: celda('entro', fmtCr(l.precio_venta_cr * l.cantidad), enLingos(l.precio_venta_cr * l.cantidad, x.tasa) + ' · ' + (l.comision_pagada_cr ? 'ya sin ' + fmtCr(l.comision_pagada_cr * l.cantidad) + ' c de comisión' : 'sin comisión')),
    gan: celda('gan', g === null ? '—' : fmtSigno(g), g === null ? null : enLingos(g, x.tasa, true) + (x.ocultas.roi ? ' · ' + fmtRoi(l.margen) + ' de ROI' : ''), tonoDe(g)),
    roi: celda('roi', fmtRoi(l.margen), null, tonoDe(g)),
    cad: celda('cad', h(CeldaOferta, { lote: l, ahora: x.ahora, manual: x.enManual })),
    fecha: celda('fecha', angosta && quien ? h(Origen, { quien: quien }, h(Vendida, { lote: l, ahora: x.ahora })) : h(Vendida, { lote: l, ahora: x.ahora }),
      angosta || l.vendido_en ? null : 'De esta venta no se guardó la hora'),
    por: celda('por', quien ? h(Origen, { quien: quien }) : null),
    bot: celda('bot', x.botones),
  };
}

// x: { filtro, angosta, ocultas, ahora, tasa, manual, caducadas, fantasmas, precio, botones }. Sin `num`:
// ahi va la flecha.
function celdasGrupo(g, x) {
  var f = x.filtro, n = g.lotes.length, iguales = g.compraMin === g.compraMax;
  var compras = iguales ? 'todos a ' + fmtLg(g.compraMin) : 'de ' + fmtLg(g.compraMin) + ' a ' + fmtLg(g.compraMax);
  var sub = f === 'vendido' ? plu(n, 'venta', 'ventas')
    : n + ' lotes · ' + (f === 'comprado' ? compras + ' c' : g.listas.length > 1 ? g.listas.length + ' precios de lista' : 'todos a ' + fmtLg(g.listas[0]) + ' c');
  // Con poco ancho no hay columna de costo: va aqui (cuantos lotes son ya lo dice la flecha).
  if (f === 'publicado' && x.angosta) sub = 'costó ' + fmtCr(g.costo) + ' c';
  function prom(v) { return [h('small', { key: 'p', className: 'iv-prom' }, 'prom.'), fmtLg(redondo1(v))]; }
  var dias = f === 'comprado' ? diasDeGrupo(g.lotes, x.ahora) : null;
  // La oferta que se dice: la que caduca antes de las vigentes; en un keko manual, la mas antigua.
  var oferta = null;
  if (f === 'publicado') {
    oferta = x.manual ? g.lotes.filter(function (l) { return l.publicado_en; })[0]
      : g.lotes.filter(function (l) { return !caducada(l, x.ahora); }).sort(function (a, b) { return restante(a, x.ahora) - restante(b, x.ahora); })[0];
    oferta = oferta || g.lotes[0];
  }
  var ultima = g.lotes[0], quien = f === 'vendido' ? quienVendio(g.lotes) : null;
  return {
    furni: h('td', { key: 'furni' }, h('div', { className: 'furni' },
      h(IconoFurni, { classname: g.classname, revision: g.revision, pila: true }),
      h('div', { style: { minWidth: 0 } },
        h('div', { className: 'furni-linea' },
          h('div', { className: 'furni-nombre', title: g.nombre }, g.nombre),
          g.ltds.slice(0, 3).map(function (y) { return h(EtiquetaLtd, { key: y, numero: y }); }),
          g.ltds.length > 3 ? h('span', { className: 'tenue mono', style: { fontSize: 11 } }, '+' + (g.ltds.length - 3)) : null,
          x.fantasmas ? h(EtiquetaFantasma, { n: x.fantasmas }) : null),
        h('div', { className: 'furni-sub' }, sub)))),
    cant: celda('cant', fmtCr(g.unidades), null, 'h-varias'),
    cu: celda('cu', iguales ? fmtLg(g.compraMin) : prom(g.compraProm), enLingos(g.compraProm, x.tasa) + (iguales ? '' : ' · promedio de ' + n + ' lotes, ' + compras)),
    costo: celda('costo', fmtCr(g.costo), enLingos(g.costo, x.tasa)),
    mano: celda('mano', g.porRevisar ? h('span', { className: 'tag tag-ambar' }, g.porRevisar + ' por revisar') : h(Dias, { dias: dias ? dias.viejo : null }),
      dias && dias.viejo !== dias.nuevo ? 'El lote más antiguo; el más nuevo, ' + (dias.nuevo === 0 ? 'de hoy' : textoDias(dias.nuevo)) : null, 'iv-dias'),
    lista: celda('lista', x.precio),
    entraria: celda('entraria', fmtCr(g.neto), f === 'publicado' ? enLingos(g.neto, x.tasa) + ' · ' + fmtLg(redondo1(g.neto / g.unidades)) + ' c/u' + (g.listas.length > 1 ? ' en promedio' : '') : null),
    venta: celda('venta', g.ventaMin === g.ventaMax ? fmtLg(g.ventaMin) : prom(g.ventaProm),
      f === 'vendido' ? enLingos(g.ventaProm, x.tasa) + (g.ventaMin === g.ventaMax ? '' : ' · promedio de ' + n + ' ventas, de ' + fmtLg(g.ventaMin) + ' a ' + fmtLg(g.ventaMax)) : null),
    entro: celda('entro', fmtCr(g.ingreso), f === 'vendido' ? enLingos(g.ingreso, x.tasa) + ' · ya sin la comisión' : null),
    gan: celda('gan', g.ganancia === null ? '—' : fmtSigno(g.ganancia),
      g.ganancia === null ? null : enLingos(g.ganancia, x.tasa, true) + (x.ocultas.roi ? ' · ' + fmtRoi(g.margen) + ' de ROI' : ''), tonoDe(g.ganancia)),
    roi: celda('roi', fmtRoi(g.margen), null, tonoDe(g.ganancia)),
    cad: celda('cad', oferta ? h(CeldaOferta, { lote: oferta, ahora: x.ahora, manual: x.manual, caducadas: x.caducadas, varios: true }) : null),
    fecha: celda('fecha', x.angosta && quien ? h(Origen, { quien: quien }, h(Vendida, { lote: ultima, ahora: x.ahora })) : h(Vendida, { lote: ultima, ahora: x.ahora }), x.angosta ? null : 'La última venta'),
    por: celda('por', quien ? h(Origen, { quien: quien }) : null),
    bot: celda('bot', x.botones),
  };
}

// ── El detalle: lo que la fila no dice, en una linea bajo el nombre ──
function DetalleLote(props) {
  var l = props.lote;
  function enlace(texto, clase, accion) { return h('button', { type: 'button', className: clase, onClick: function (e) { e.stopPropagation(); accion(l); } }, texto); }
  var ayudaPub = l.publicado_por === 'manual' ? AYUDA_PUBLICADO_MANUAL : AYUDA_PUBLICADO;
  return h('div', { className: 'md h-md' },
    detalleLote(l, props.sniper, props.ocultas).map(function (d) {
      var dinero = d.cr !== undefined && d.cr !== null;
      return h('dl', { key: d.clave, 'data-tip': (dinero ? enLingos(d.cr, props.tasa) : d.clave === 'publicado' ? ayudaPub : d.ayuda) || null }, h('dt', null, d.titulo),
        h('dd', null, dinero ? [fmtLg(d.cr), h('i', { key: 'c' }, 'c')] : d.texto, d.nota ? h('small', null, d.nota) : null));
    }),
    h('dl', null, h('dt', null, 'Número LTD'), h('dd', null, l.numero_ltd ? h('span', { className: 'iv-ltd' }, '#' + l.numero_ltd) : null,
      enlace(l.numero_ltd ? 'Cambiar' : 'Agregar', 'iv-enlace', props.onLtd))),
    // Lo publicado no se borra: se retira o se registra su venta.
    l.estado === 'publicado' ? null : h('div', { className: 'md-enl' }, enlace('Eliminar lote', 'neg', props.onEliminar)),
    l.notas ? h('p', { className: 'md-notas' }, 'Notas: ' + l.notas) : null);
}

// El keko de una venta (su cabeza y su nombre), como en las cabeceras de los bloques.
function ChipKeko(props) {
  var lista = props.kekos || [];
  var k = lista.find(function (x) { return claveKeko(x.nombre) === claveKeko(props.nombre); }) || { nombre: props.nombre, origen: 'sniper' };
  return h('span', { className: 'chip-keko' }, h(AvatarKeko, { keko: k, tam: 18 }), h('b', null, k.nombre));
}

// Pestaña «Por asignar»: una fila por venta, con cuando, de que keko, el furni, el precio
// (y lo que entraria neto), por que no se asigno sola y sus dos acciones.
// En un keko manual la app no sigue la caducidad: su columna dice hace cuanto lo publicaste.
var MANUAL_PUBLICADO = { cad: { titulo: 'Publicado', ayuda: 'Hace cuánto lo publicaste' } };

// Con poco ancho, el motivo y los botones bajan a una segunda linea: asi nunca quedan cortados.
function TablaPorAsignar(props) {
  var ventas = props.ventas;
  var medida = useEscalon(minimosDe('por_asignar'));
  var angosta = medida.escalon === ultimoEscalon('por_asignar');
  var cols = columnasDe('por_asignar', medida.escalon);
  if (!ventas.length) {
    return h('div', { className: 'tabla-caja' }, h('div', { className: 'vacio' },
      props.q ? 'Ninguna venta por asignar coincide.' : 'No hay ventas por asignar: todo lo que vendió el Sniper ya está en Vendido.'));
  }
  return h('div', { className: 'tabla-caja', ref: medida.ref },
    h('table', { className: 'tabla pa-tabla' },
      h(Columnas, { anchos: anchosDe(cols) }),
      h(Titulos, { cols: cols }),
      h('tbody', null, ventas.map(function (v) {
        return h(Barrera, { key: v.id, tipo: 'fila', columnas: cols.length, etiqueta: 'La venta por asignar Nº ' + v.id,
            donde: 'Inventario › por asignar Nº ' + v.id, onVerErrores: props.onVerErrores },
          h(Dibujar, { dibujar: function () {
            var f = nombreVentaPendiente(v, props.furnis);
            var neto = Number(v.precio) - calcularComision(Number(v.precio));
            var botones = h('span', { style: { display: 'inline-flex', gap: 6 } },
              h('button', { className: 'btn btn-chico btn-verde', onClick: function () { props.onAsignar(v); } }, h(Ico, { name: 'check', size: 12, sw: 2.4 }), 'Asignar a un lote…'),
              h('button', { className: 'btn btn-chico', onClick: function () { props.onDescartar(v); } }, 'Descartar'));
            var fila = h('tr', { key: 'v', className: 'fila' + (angosta ? ' pa-arriba' : '') }, enOrden(cols, {
              fecha: celda('fecha', h(Vendida, { lote: v, ahora: Date.now() })),
              furni: celda('furni', h(NombreFurni, { furni: { nombre: f.nombre, classname: f.classname, revision: f.revision, numero_ltd: v.numero_ltd },
                sub: f.registrado ? null : 'furni sin registrar en la app' })),
              keko: celda('keko', h(ChipKeko, { nombre: v.keko, kekos: props.kekos })),
              venta: celda('venta', fmtCr(v.precio), enLingos(Number(v.precio), props.tasa)),
              entro: celda('entro', fmtCr(neto), enLingos(neto, props.tasa) + ' · ya sin ' + fmtCr(v.precio - neto) + ' c de comisión'),
              motivo: celda('motivo', v.motivo, null, 'motivo-venta'),
              bot: celda('bot', botones),
            }));
            return angosta ? [fila, h('tr', { key: 'm', className: 'pa-abajo' }, h('td', null), h('td', { colSpan: cols.length - 1 },
              h('div', null, h('span', { className: 'motivo-venta' }, v.motivo), botones)))] : fila;
          } }));
      }))));
}

// Lo que dice la cabecera de un bloque en cada pestana (encabezado C, v1.8.0): la capsula
// «lotes · und · dinero» (el costo en Comprado; la ganancia en Publicado y Vendido) y el
// globo con el dinero de cada furni (core/grupos.js, composicionLotes).
function resumenBloque(lotes, filtro) {
  var n = lotes.length;
  var r = { n: n, nTexto: filtro === 'vendido' ? (n === 1 ? 'venta' : 'ventas') : (n === 1 ? 'lote' : 'lotes'), und: sumar(lotes, 'cantidad') };
  r.dinero = filtro === 'comprado'
    ? { tipo: 'costo', valor: sumar(lotes, 'costo_total_cr'), texto: 'costo' }
    : { tipo: 'ganancia', valor: sumar(lotes, 'ganancia_cr'), texto: filtro === 'publicado' ? 'ganancia esperada' : 'ganancia', sufijo: filtro === 'publicado' ? 'esperada' : null };
  return r;
}
var TEXTOS_COMPOSICION = {
  comprado: { titulo: 'Dónde está tu inversión', pie: 'Lo que costó lo que tienes en mano en este keko, por furni.' },
  publicado: { titulo: 'Entraría total, por furni', pie: 'Lo que recibirías, ya sin la comisión, si se vende todo lo publicado en este keko.' },
  vendido: { titulo: 'De dónde vienen tus ingresos', pie: 'Lo que entró por cada furni vendido en este keko (si fue en el mercadillo, el neto).' },
};

// ── Agrupado por furni (v1.8.0) ──
// La franja de precios de compra: cada punto es un lote (mas grande, mas unidades) y la
// marca dorada es el promedio. Pasar el raton por un punto ilumina su fila, y al reves.
function FranjaPrecios(props) {
  var f = props.franja;
  var g = props.grupo;
  var porId = {};
  g.lotes.forEach(function (l) { porId[l.id] = l; });
  return h('div', { className: 'franja' },
    h('span', null, 'Costo c/u'),
    h('span', { className: 'mono' }, fmtLg(f.min)),
    h('div', { className: 'eje' },
      h('span', { className: 'media', style: { left: f.posPromedio + '%' }, title: 'Promedio: ' + fmtLg(redondo1(f.promedio)) + ' c/u' }),
      f.puntos.map(function (p) {
        var l = porId[p.id];
        return h('span', { key: p.id, className: 'pt' + (p.pendiente ? ' pend' : '') + (props.resaltado === p.id ? ' resalta' : ''),
          style: { left: p.pos + '%', width: p.tam, height: p.tam },
          title: 'Lote Nº ' + p.id + ' · ' + l.cantidad + ' und a ' + fmtLg(l.precio_compra_cr) + ' c/u' + (p.pendiente ? ' (por revisar)' : ''),
          onMouseEnter: function () { props.onResaltar(p.id); }, onMouseLeave: function () { props.onResaltar(null); } });
      })),
    h('span', { className: 'mono' }, fmtLg(f.max)),
    h('span', null, 'promedio ', h('b', { className: 'mono' }, fmtLg(redondo1(f.promedio))), ' · ' + fmtCr(g.unidades) + ' und · ' + fmtCr(g.costo) + ' c'));
}

// Un furni con varios lotes: su fila con los totales y, debajo, el desplegable con sus
// lotes (siempre en la pagina para que la animacion sea suave; cerrado, inerte y oculto).
// `filasLote(l, op)` dibuja cada lote, con su detalle y sus botones.
function GrupoFurni(props) {
  var g = props.grupo;
  var filtro = props.filtro;
  var abierto = props.abierto;
  var sR = useState(null); var resaltado = sR[0]; var setResaltado = sR[1];
  var franja = filtro === 'comprado' ? franjaPrecios(g) : null;
  var n = g.lotes.length;
  function alternar(e) { if (e) e.stopPropagation(); props.onAlternar(); }
  // Los botones del furni (decision 4 de la maqueta). No pliegan la fila.
  var acc = props.acciones || {};
  function boton(clase, icono, texto, titulo, accion) {
    return h('button', { key: texto, className: 'btn btn-chico' + (clase ? ' ' + clase : ''), title: titulo, onClick: function (e) { e.stopPropagation(); accion(g); } },
      icono ? h(Ico, { name: icono, size: icono === 'lock' ? 11 : 12 }) : null, texto);
  }
  var enManoLibres = g.unidades - g.unidadesPorRevisar;
  // «Retirar»: lo que publicaste tu y, desde la v1.10.0, lo del Sniper que ya caduco.
  var hayRetirable = g.lotes.some(function (l) { return retirable(l, props.ahora); });
  var soloCaducadas = hayRetirable && !g.lotes.some(function (l) { return l.publicado_por === 'manual'; });
  var botones = filtro === 'comprado'
    ? [enManoLibres > 0 ? boton('btn-morado', 'store', 'Publicar todo', 'Ya lo pusiste en el mercadillo de Habbo: pasan a Publicado las ' + enManoLibres + ' und en mano de este furni en este keko, de la más antigua a la más nueva', acc.publicarTodo) : null,
       boton('', null, 'Vender', 'Lo vendiste fuera del Sniper (tradeo o venta desde otro keko): salen de este keko, de los lotes más antiguos o del que elijas', acc.vender)]
    : filtro === 'publicado'
    ? [boton('', 'lock', 'Vendido', 'Registrar la venta de lo publicado de este furni en este keko (eliges el precio de lista y cuántas)', acc.vendido),
       hayRetirable ? boton('', 'undo', 'Retirar', soloCaducadas ? 'Su oferta caducó: ya no está a la venta. Vuelve a Comprado'
         : 'Lo quitaste del mercadillo: lo que publicaste tú (y lo del Sniper ya caducado) vuelve a Comprado', acc.retirar) : null]
    : [];
  var hayBotones = botones.some(Boolean);
  var celdas = celdasGrupo(g, { filtro: filtro, angosta: props.angosta, ocultas: props.ocultas, ahora: props.ahora, tasa: props.tasa, manual: props.manual,
    caducadas: filtro === 'publicado' ? unidadesCaducadas(g.lotes, props.ahora, props.sniper) : 0,
    fantasmas: filtro === 'publicado' ? unidadesFantasma(g.lotes, props.fantasmaIds) : 0,
    precio: filtro === 'publicado' ? h(PrecioLista, { texto: textoListas(g.listas), titulo: 'Cambiar el precio de lista de este furni (en este keko lo llevas tú)',
      onCambiar: props.manual ? function () { acc.cambiarPrecio(g); } : null }) : null,
    botones: hayBotones ? h('span', { className: 'iv-botones' }, botones.filter(Boolean)) : null });
  return [
    h('tr', { key: 'g', className: 'fila-grupo' + (abierto ? ' abierto' : '') + (g.porRevisar ? ' con-revisar' : ''), onClick: alternar },
      h('td', null, h('div', { className: 'g-cel' },
        h('button', { type: 'button', className: 'g-flecha', 'aria-expanded': abierto, onClick: alternar,
          'aria-label': (abierto ? 'Ocultar' : 'Ver') + ' los ' + n + ' lotes de ' + g.nombre }, h(Ico, { name: 'chevright', size: 13, sw: 2.6 })),
        h('span', { className: 'g-n mono' }, '×' + n))),
      enOrden(props.cols.slice(1), celdas)),
    h('tr', { key: 'l', className: 'fila-lotes' + (abierto ? ' abierto' : '') + (props.animar ? ' animar' : '') },
      h('td', { colSpan: props.cols.length },
        h('div', { className: 'desp' },
          h('div', { className: 'desp-in', 'aria-hidden': !abierto, inert: abierto ? undefined : '' },
            h('div', { className: 'desp-marco' },
              franja ? h(FranjaPrecios, { franja: franja, grupo: g, resaltado: resaltado, onResaltar: setResaltado }) : null,
              h('table', { className: 'tabla sub' },
                h(Columnas, { anchos: props.anchos, fijarPrimera: true }),
                h('tbody', null, g.lotes.map(function (l, i) {
                  return h(Barrera, { key: l.id, tipo: 'fila', columnas: props.cols.length, etiqueta: 'El lote Nº ' + l.id,
                      donde: 'Inventario › lote Nº ' + l.id, onVerErrores: props.onVerErrores },
                    h(Dibujar, { dibujar: function () {
                      return props.filasLote(l, { dentro: true, indice: i, ultimo: i === n - 1, primero: g.primero === l.id,
                        resaltado: resaltado === l.id, onResaltar: setResaltado });
                    } }));
                })))))))),
  ];
}

export function InventarioView(props) {
  var compras = props.compras;
  var pendientes = props.pendientes;
  var sQ = useState(props.filtroFurni || ''); var q = sQ[0]; var setQ = sQ[1];
  var sF = useState('comprado'); var filtro = sF[0]; var setFiltro = sF[1];
  var sA = useState(null); var abierto = sA[0]; var setAbierto = sA[1];
  var sEnv = useState(false); var enviando = sEnv[0]; var setEnviando = sEnv[1];
  var sConf = useState(null); var confirmacion = sConf[0]; var setConfirmacion = sConf[1];
  // Furnis abiertos: los que dejaste abiertos (se recuerdan en este equipo, core/grupos.js);
  // al buscar, todos los que coinciden, salvo los que cierres durante esa busqueda.
  var sAb = useState(leerAbiertos); var abiertos = sAb[0]; var setAbiertos = sAb[1];
  var sCq = useState([]); var cerradosBusqueda = sCq[0]; var setCerradosBusqueda = sCq[1];
  // Los recien abiertos (por un segundo): solo ellos animan la entrada de sus lotes; lo que
  // ya estaba abierto al entrar se ve sin animar.
  var sAn = useState(null); var animados = sAn[0]; var setAnimados = sAn[1];
  useEffect(function () { setCerradosBusqueda([]); }, [q]);
  var usaKekos = !!(props.kekos && props.kekos.disponible);
  var listaKekos = usaKekos ? props.kekos.kekos : [];
  // Los kekos de un Sniper (v2.1.0): en los demas (manuales) no se sigue la caducidad y el
  // precio de lo publicado se cambia con el lapiz. Sin la lista de kekos, todo como antes.
  var sniper = clavesSniper(usaKekos ? props.kekos.kekos : null);
  // Ventas por asignar: null sin la migracion 20261015000000 (no hay pestaña).
  var porAsignar = props.porAsignar && props.porAsignar.disponible ? props.porAsignar.ventas || [] : null;
  var enBandeja = filtro === 'por_asignar' && !!porAsignar;
  // Si no caben todas las columnas, las de ANGOSTAS (los anchos siempre son fijos: la tabla de los
  // lotes de cada furni repite estas columnas y debe coincidir con ellas).
  var pestana = enBandeja ? 'vendido' : filtro;
  var medida = useEscalon(minimosDe(pestana));
  var angosta = medida.escalon === ultimoEscalon(pestana);
  var cols = columnasDe(pestana, medida.escalon), ocultas = ocultasDe(pestana, cols);
  var anchos = anchosDe(cols);
  // La cabecera de la app (donde van «Venta» y «+ Compra») ya existe al montar esta vista.
  var sHu = useState(null); var hueco = sHu[0]; var setHueco = sHu[1];
  useEffect(function () { setHueco(document.getElementById('cab-acciones')); }, []);
  // Lo que mide la barra fija: las cabeceras de los kekos y los titulos se quedan debajo.
  var sBa = useState(null); var nodoBarra = sBa[0]; var setNodoBarra = sBa[1];
  var sMb = useState({ alto: 60, angosta: false }); var barra = sMb[0]; var setBarra = sMb[1];
  useEffect(function () {
    if (!nodoBarra) return undefined;
    function medir() {
      var alto = nodoBarra.offsetHeight, poca = nodoBarra.clientWidth < 820;
      setBarra(function (b) { return b.alto === alto && b.angosta === poca ? b : { alto: alto, angosta: poca }; });
    }
    medir();
    if (!window.ResizeObserver) return undefined;
    var cuadro = 0;
    var ro = new ResizeObserver(function () { cancelAnimationFrame(cuadro); cuadro = requestAnimationFrame(medir); });
    ro.observe(nodoBarra);
    return function () { ro.disconnect(); cancelAnimationFrame(cuadro); };
  }, [nodoBarra]);
  useEffect(function () { if (props.filtroFurni) { setQ(props.filtroFurni); setFiltro(props.filtroEstado || 'comprado'); } }, [props.filtroFurni, props.filtroEstado]);
  // La hora con la que se dice cuanto le queda a cada oferta y los dias en mano: al minuto.
  var sAhora = useState(Date.now); var ahora = sAhora[0]; var setAhora = sAhora[1];
  useEffect(function () {
    if (enBandeja) return undefined;
    setAhora(Date.now());
    var t = setInterval(function () { setAhora(Date.now()); }, 60000);
    return function () { clearInterval(t); };
  }, [filtro, enBandeja]);
  // Clic en el aviso de ventas del Sniper: Vendido (en el bloque de ese keko) o la bandeja.
  // Desde el Historial («Ver en el Inventario») llega tambien `lote`: se abre su detalle (y su
  // furni, si tiene varios lotes) y se baja hasta el, iluminado un momento. Desde el aviso de
  // lo que volvio del Mercadillo llegan `filtro: 'comprado'` y `lotes` (varios): se iluminan
  // todos, sin abrir ningun detalle.
  var sDest = useState(null); var destacado = sDest[0]; var setDestacado = sDest[1];
  useEffect(function () {
    var a = props.abrir;
    if (!a) return undefined;
    var destino = ['por_asignar', 'comprado', 'publicado'].indexOf(a.filtro) !== -1 ? a.filtro : 'vendido';
    var ids = a.lote ? [a.lote] : (a.lotes || []);
    setQ('');
    setAbierto(a.lote || null);
    setFiltro(destino);
    if (destino === 'por_asignar' || (!a.keko && !ids.length)) return undefined;
    var lotes = ids.map(function (id) { return compras.find(function (x) { return x.id === id && x.estado === destino; }); }).filter(Boolean);
    var lista = abiertos;
    lotes.forEach(function (l) {
      var clave = claveGrupo(l.keko, destino, l.furni_id);
      var hermanos = compras.filter(function (x) { return x.estado === destino && x.furni_id === l.furni_id && claveKeko(x.keko) === claveKeko(l.keko); }).length;
      if (hermanos > 1 && lista.indexOf(clave) === -1) lista = alternarAbierto(lista, clave, true);
    });
    if (lista !== abiertos) guardar(lista);
    if (lotes.length) setDestacado(lotes.map(function (l) { return l.id; }));
    var t = setTimeout(function () {
      var el = lotes.length ? document.getElementById('lote-' + lotes[0].id) : null;
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else if (a.keko) { el = document.getElementById('bk-' + claveKeko(a.keko)); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    }, lotes.length ? 450 : 150);
    var t2 = lotes.length ? setTimeout(function () { setDestacado(null); }, 2600) : null;
    return function () { clearTimeout(t); if (t2) clearTimeout(t2); };
  }, [props.abrir && props.abrir.vez]);
  // Sin la migracion (o si se fue la ultima venta y la pestaña se oculta), a Vendido.
  useEffect(function () { if (filtro === 'por_asignar' && !porAsignar) setFiltro('vendido'); }, [filtro, !!porAsignar]);

  var cuenta = useMemo(function () {
    var c = { comprado: 0, publicado: 0, vendido: 0 };
    compras.forEach(function (l) { c[l.estado]++; });
    return c;
  }, [compras]);

  var visibles = enBandeja ? [] : compras.filter(function (l) {
    return l.estado === filtro && (!q || normalizar(l.nombre).indexOf(normalizar(q)) !== -1);
  }).sort(function (a, b) { return (b.pendiente ? 1 : 0) - (a.pendiente ? 1 : 0) || b.id - a.id; });
  var ventasVisibles = enBandeja ? porAsignar.filter(function (v) {
    return !q || normalizar(nombreVentaPendiente(v, props.furnis).nombre).indexOf(normalizar(q)) !== -1;
  }) : [];
  var agrupado = agruparPorKeko(visibles, listaKekos, function (l) { return l.keko; });
  // El Sniper de un keko (para «La registró»).
  function sniperDe(keko) {
    var k = listaKekos.find(function (x) { return claveKeko(x.nombre) === claveKeko(keko); });
    return k && k.snipers && k.snipers.length ? k.snipers.join(', ') : null;
  }

  // Los botones de la fila de un furni (Inventario agrupado). Todos los lotes del grupo son
  // del mismo furni y del mismo keko: el primero basta para saber cuales.
  var accionesFurni = {
    publicarTodo: function (g) { var l = g.lotes.find(function (x) { return !x.pendiente; }); if (l) props.onPublicar(l); },
    vender: function (g) { props.onVenderEnMano(g.lotes[0]); },
    vendido: function (g) { props.onVenderFurni(g.lotes[0]); },
    retirar: function (g) { props.onRetirarFurni(g.lotes[0]); },
    cambiarPrecio: function (g) { props.onCambiarPrecioFurni(g.lotes[0]); },
  };

  // ── Furnis abiertos ──
  function claveDe(keko, g) { return claveGrupo(keko.nombre, filtro, g.furni_id !== null && g.furni_id !== undefined ? g.furni_id : g.clave); }
  function grupoAbierto(clave) { return q ? cerradosBusqueda.indexOf(clave) === -1 : abiertos.indexOf(clave) !== -1; }
  function seAnima(clave) { return !!animados && Date.now() - animados.t < 1200 && animados.claves.indexOf(clave) !== -1; }
  function guardar(lista) { setAbiertos(lista); guardarAbiertos(lista); }
  function alternarGrupo(clave) {
    var abrir = !grupoAbierto(clave);
    if (q) setCerradosBusqueda(abrir ? cerradosBusqueda.filter(function (x) { return x !== clave; }) : cerradosBusqueda.concat([clave]));
    else guardar(alternarAbierto(abiertos, clave, abrir));
    if (abrir) setAnimados({ claves: [clave], t: Date.now() });
  }
  // Las claves de los furnis con varios lotes de esta pestaña («Abrir todo / Cerrar todo»).
  // Si un bloque trae un dato raro, su propia barrera lo dice: aqui solo se salta.
  var clavesGrupos = [];
  if (!enBandeja) {
    agrupado.bloques.forEach(function (b) {
      try {
        agruparPorFurni(b.items, filtro).forEach(function (g) { if (g.lotes.length > 1) clavesGrupos.push(claveDe(b.keko, g)); });
      } catch (_) { /* lo dibuja su barrera */ }
    });
  }
  var todosAbiertos = clavesGrupos.length > 0 && clavesGrupos.every(grupoAbierto);
  function abrirOCerrarTodo() {
    if (todosAbiertos) {
      if (q) setCerradosBusqueda(clavesGrupos.slice());
      else guardar(abiertos.filter(function (c) { return clavesGrupos.indexOf(c) === -1; }));
      return;
    }
    var cerrados = clavesGrupos.filter(function (c) { return !grupoAbierto(c); });
    if (q) setCerradosBusqueda([]);
    else guardar(cerrados.reduce(function (lista, c) { return alternarAbierto(lista, c, true); }, abiertos));
    setAnimados({ claves: cerrados, t: Date.now() });
  }

  // Ejecuta la accion confirmada y cierra el dialogo al terminar.
  function ejecutar(accion) {
    _submitGuard(enviando, setEnviando, function () {
      return accion().then(function () { setConfirmacion(null); });
    });
  }
  function revertir(l) {
    setConfirmacion({ titulo: 'Deshacer la venta', icono: 'undo', textoBoton: 'Deshacer venta',
      mensaje: h('span', null, '¿Deshacer la venta del lote Nº ', h('b', null, l.id), ' (', l.cantidad, ' × ', l.nombre, ')? Las unidades vuelven a su estado anterior.'),
      accion: function () {
        return API.post('/api/compras/' + l.id + '/revertir', {}).then(function (r) { if (r) props.onCambio(r.fusionada ? 'Venta deshecha: las unidades volvieron a su lote' : 'Venta deshecha'); });
      } });
  }
  function retirar(l) {
    // Lo del Sniper solo se retira aqui si su oferta ya caduco (migracion 20261017000000).
    var delSniperCaducado = l.publicado_por !== 'manual';
    setConfirmacion({ titulo: 'Retirar del mercadillo', icono: 'undo', textoBoton: 'Retirar',
      mensaje: h('span', null, '¿Retirar del mercadillo ', h('b', null, l.cantidad + ' × ' + l.nombre), ' (lote Nº ', l.id, ')? Vuelve a Comprado, en mano.',
        delSniperCaducado ? h('span', { className: 'suave', style: { display: 'block', marginTop: 8, fontSize: 12 } },
          'Lo publicó el Sniper y su oferta caducó, así que ya no está a la venta. Si ya lo tienes de vuelta en tu inventario, no hace falta: la próxima foto del Sniper lo devuelve solo.') : null),
      accion: function () {
        return API.post('/api/compras/' + l.id + '/retirar', {}).then(function (r) {
          if (r) { setAbierto(null); props.onCambio(r.fusionada ? 'Retirado: las unidades volvieron a su lote en Comprado' : 'Retirado: el lote volvió a Comprado'); }
        });
      } });
  }
  function eliminar(l) {
    setConfirmacion({ titulo: 'Eliminar lote', peligro: true, icono: 'trash', textoBoton: 'Eliminar lote',
      mensaje: h('span', null, '¿Eliminar el lote Nº ', h('b', null, l.id), ' (', l.cantidad, ' × ', l.nombre, ')? No se puede deshacer.'),
      accion: function () {
        return API.del('/api/compras/' + l.id).then(function (r) { if (r) { setAbierto(null); props.onCambio('Lote eliminado'); } });
      } });
  }

  // Las filas de un lote (y su detalle, si esta abierto). Se dibujan DENTRO de su
  // barrera: si un lote trae un dato raro, solo su fila lo dice.
  // `op.dentro`: el lote va dentro de su furni (Inventario agrupado): cuelga de la rama,
  // entra en cascada (`op.indice`), dice su fecha en vez del nombre, lleva «1º en salir» si
  // toca y se ilumina junto con su punto de la franja de precios.
  function filasLote(l, op) {
    op = op || {};
    var abiertoEste = abierto === l.id;
    var publicado = l.estado === 'publicado';
    var enManual = publicado && enKekoManual(l, sniper);
    var clase = 'fila' + (abiertoEste ? ' abierta' : '') + (l.pendiente ? ' huerfana' : '')
      + (op.dentro ? ' lote' + (op.ultimo ? ' ultimo' : '') + (op.resaltado ? ' resalta' : '') : '') + (destacado && destacado.indexOf(l.id) !== -1 ? ' destacada' : '');
    function boton(clase, icono, texto, titulo, accion, mas) {
      return h('button', Object.assign({ key: titulo, className: 'btn btn-chico' + clase, title: titulo, onClick: function (e) { e.stopPropagation(); accion(l); } }, mas),
        icono ? h(Ico, { name: icono, size: icono === 'lock' ? 11 : 12 }) : null, texto);
    }
    var botones = publicado
      ? [boton('', 'lock', 'Vendido', 'Registrar la venta de lo publicado', props.onVender),
         retirable(l, ahora) ? boton('', 'undo', 'Retirar', l.publicado_por === 'manual' ? 'Lo quitaste del mercadillo: vuelve a Comprado' : 'Su oferta caducó: ya no está a la venta. Vuelve a Comprado', retirar, { disabled: enviando }) : null]
      : l.estado === 'comprado'
      ? [l.pendiente ? null
          // Dentro de su furni: solo este lote (o una parte, que se divide).
          : op.dentro ? boton(' btn-morado', 'store', 'Publicar', 'Ya pusiste este lote en el mercadillo de Habbo: pasa a Publicado solo este lote (si publicas menos unidades, el lote se divide)', props.onPublicarLote)
          : boton(' btn-morado', 'store', 'Publicar', 'Ya lo pusiste en el mercadillo de Habbo: pasa a Publicado (todas sus unidades en mano)', props.onPublicar),
         boton('', null, 'Vender', 'Lo vendiste fuera del Sniper: tradeo o venta desde otro keko', props.onVender)]
      : [boton('', 'undo', null, 'Deshacer la venta', revertir, { 'aria-label': 'Deshacer la venta' })];
    var celdas = celdasLote(l, { dentro: op.dentro, primero: op.primero, angosta: angosta, ocultas: ocultas, ahora: ahora, tasa: props.tasa, enManual: enManual,
      fantasma: publicado && props.fantasmaIds && props.fantasmaIds.has(Number(l.id)),
      precio: publicado ? h(PrecioLista, { texto: fmtLg(l.precio_lista) + (l.moneda_lista === 'lingos' ? ' L' : ''), titulo: 'Cambiar el precio de lista (en ' + l.keko + ' lo llevas tú)',
        onCambiar: enManual ? function () { props.onCambiarPrecio(l); } : null }) : null,
      botones: h('span', { className: 'iv-botones' }, botones) });
    var filas = [h('tr', { key: l.id, id: 'lote-' + l.id, className: clase, onClick: function () { setAbierto(abiertoEste ? null : l.id); },
        style: op.dentro ? { '--i': op.indice } : undefined,
        onMouseEnter: op.onResaltar ? function () { op.onResaltar(l.id); } : undefined,
        onMouseLeave: op.onResaltar ? function () { op.onResaltar(null); } : undefined }, enOrden(cols, celdas))];
    if (abiertoEste) {
      filas.push(h('tr', { key: l.id + '-d', className: 'iv-det' + (op.dentro ? ' dentro' : '') }, h('td', null), h('td', { colSpan: cols.length - 1 },
        h(DetalleLote, { lote: l, ocultas: ocultas, sniper: sniperDe(l.keko), tasa: props.tasa, onLtd: props.onLtd, onEliminar: eliminar }))));
    }
    return filas;
  }

  // La tarjeta de un keko, dentro de su propia barrera: si falla, los demas kekos siguen.
  function bloqueDe(b) {
    var k = b.keko;
    var pendientesAqui = b.items.filter(function (l) { return l.pendiente; }).length;
    return h(BloqueKeko, { key: k.clave, keko: k, resumen: resumenBloque(b.items, filtro), composicion: composicionLotes(b.items, filtro),
        textos: TEXTOS_COMPOSICION[filtro],
        aviso: pendientesAqui ? h('span', { className: 'tag tag-ambar' }, h(Ico, { name: 'radar', size: 11 }), pendientesAqui + ' por revisar') : null,
        accion: filtro === 'comprado' && usaKekos && k.origen !== 'sin' && !k.desconocido
          ? h('button', { className: 'btn btn-pil', title: 'Registrar una compra ya asignada a ' + k.nombre, onClick: function () { props.onNueva(k.nombre); } },
              h(Ico, { name: 'plus', size: 13, sw: 2.6 }), 'Compra') : null },
      h('table', { className: 'tabla iv-tabla' + (angosta ? ' iv-ang' : '') },
        h(Columnas, { anchos: anchos, fijarPrimera: true }),
        h(Titulos, { cols: cols, otros: enKekoManual({ keko: k.nombre }, sniper) ? MANUAL_PUBLICADO : null }),
        // Una fila por furni (core/grupos.js); un furni con un solo lote, la del lote. Cada
        // furni y cada lote tienen su barrera: si uno trae un dato raro, solo el lo dice.
        h('tbody', null, agruparPorFurni(b.items, filtro).map(function (gr) {
          if (gr.lotes.length === 1) {
            var l = gr.lotes[0];
            return h(Barrera, { key: 'l' + l.id, tipo: 'fila', columnas: cols.length, etiqueta: 'El lote Nº ' + l.id,
                donde: 'Inventario › lote Nº ' + l.id, onVerErrores: props.onVerErrores },
              h(Dibujar, { dibujar: function () { return filasLote(l); } }));
          }
          var clave = claveDe(k, gr);
          var nombre = typeof gr.nombre === 'string' ? gr.nombre : 'este furni';
          return h(Barrera, { key: 'g' + gr.clave, tipo: 'fila', columnas: cols.length, etiqueta: 'El furni «' + nombre + '»',
              donde: 'Inventario › ' + nombreBloque(k) + ' › ' + nombre, onVerErrores: props.onVerErrores },
            h(Dibujar, { dibujar: function () {
              return h(GrupoFurni, { grupo: gr, filtro: filtro, abierto: grupoAbierto(clave), animar: seAnima(clave), ahora: ahora,
                onAlternar: function () { alternarGrupo(clave); }, filasLote: filasLote, cols: cols, anchos: anchos, angosta: angosta, ocultas: ocultas, tasa: props.tasa,
                acciones: accionesFurni, onVerErrores: props.onVerErrores, fantasmaIds: props.fantasmaIds,
                sniper: sniper, manual: filtro === 'publicado' && enKekoManual({ keko: k.nombre }, sniper) });
            } }));
        }))));
  }

  // La barra: buscar, las pestañas con cuantos lotes hay (sus totales, en el globo) y abrir todo.
  function ayudaPestana(e) {
    var t = totalPestana(compras, e);
    return plu(t.unidades, 'unidad', 'unidades') + ' · ' + t.verbo + ' ' + fmtCr(t.dinero) + ' c (' + enLingos(t.dinero, props.tasa) + ')';
  }
  function pestanaBoton(clave, texto, n, ayuda, clase) {
    return h('button', { key: clave, type: 'button', 'data-tab': clave, 'aria-pressed': filtro === clave, className: clase || null, 'data-tip': ayuda,
      onClick: function () { setFiltro(clave); if (clave === 'por_asignar') setAbierto(null); } }, texto, h('small', null, fmtCr(n)));
  }
  var caducadas = filtro === 'publicado' ? avisoCaducadas(visibles.filter(function (l) { return caducadaVisible(l, ahora, sniper); })) : null;

  return h('div', { className: 'contenedor fade-in iv', style: { '--alto-barra': barra.alto + 'px' } },
    hueco ? createPortal(h('div', { className: 'iv-cab' },
      h('button', { className: 'btn', onClick: props.onVentaManual, 'data-tip': 'Registrar una venta hecha fuera del Sniper: un tradeo o una venta desde otro keko' }, h(Ico, { name: 'tag', size: 14 }), 'Venta'),
      h('button', { className: 'btn btn-verde', onClick: function () { props.onNueva(); } }, h(Ico, { name: 'plus', size: 14, sw: 2.4 }), 'Compra')), hueco) : null,

    h('div', { className: 'iv-barra' + (barra.angosta ? ' iv-ang' : ''), ref: setNodoBarra },
      h('label', { className: 'h-buscar' }, h(Ico, { name: 'search', size: 15 }),
        h('input', { className: 'inp', placeholder: 'Buscar furni', 'aria-label': 'Buscar furni', value: q, onChange: function (e) { setQ(e.target.value); } })),
      h('div', { className: 'rz-tabs', role: 'group', 'aria-label': 'Pestaña' },
        FILTROS.map(function (x) { return pestanaBoton(x[0], x[1], cuenta[x[0]], ayudaPestana(x[0])); }),
        porAsignar ? pestanaBoton('por_asignar', 'Por asignar', porAsignar.length,
          'Ventas que registró el Sniper y la app no supo de qué lote salieron. Si después llega la publicación que faltaba, se asignan solas', porAsignar.length ? 'azul' : null) : null),
      clavesGrupos.length ? h('button', { type: 'button', className: 'iv-todo', onClick: abrirOCerrarTodo,
          'data-tip': todosAbiertos ? 'Cerrar todos los furnis con varios lotes' : 'Abrir todos los furnis con varios lotes' },
        h(Ico, { name: todosAbiertos ? 'contraer' : 'expandir', size: 13 }), todosAbiertos ? 'Cerrar todo' : 'Abrir todo') : null),

    h(Avisos, { pendientes: pendientes, caducadas: caducadas, onActivado: props.onCambio }),

    // Furnis fantasma de antes de la 1.10.0 (v1.10.1).
    filtro === 'publicado' ? props.avisoFantasmas || null : null,

    enBandeja
      ? h(TablaPorAsignar, { ventas: ventasVisibles, q: q, tasa: props.tasa, furnis: props.furnis, kekos: listaKekos, onVerErrores: props.onVerErrores,
          onAsignar: props.onAsignarVenta, onDescartar: props.onDescartarVenta })
    : visibles.length === 0
      ? h('div', { className: 'tabla-caja' }, h('div', { className: 'vacio' }, !compras.length ? 'Aún no hay compras. Registra una o importa tu Excel desde Ajustes.'
          : q ? 'Ningún lote coincide en esta pestaña.'
          : filtro === 'publicado' ? 'No hay nada publicado en el mercadillo.' : filtro === 'vendido' ? 'Aún no hay ventas.' : 'No tienes nada en mano.'))
      : h('div', null,
          h(IndiceKekos, { bloques: agrupado.bloques, cuenta: function (b) { return fmtCr(sumar(b.items, 'cantidad')); } }),
          h('div', { className: 'bk-lista', ref: medida.ref }, agrupado.bloques.map(function (b) {
            return h(Barrera, { key: b.keko.clave, tipo: 'bloque', etiqueta: 'El bloque de ' + nombreBloque(b.keko),
                donde: 'Inventario › ' + nombreBloque(b.keko), onVerErrores: props.onVerErrores },
              h(Dibujar, { dibujar: function () { return bloqueDe(b); } }));
          })),
          q ? null : h(KekosVacios, { nombres: agrupado.vacios, texto: VACIOS[filtro] })),
    confirmacion ? h(Confirmar, Object.assign({}, confirmacion, { enviando: enviando,
      onClose: function () { setConfirmacion(null); }, onConfirmar: function () { ejecutar(confirmacion.accion); } })) : null);
}
