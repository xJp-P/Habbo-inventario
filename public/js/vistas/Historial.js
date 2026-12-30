// public/js/vistas/Historial.js — el Historial de ventas (v1.9.0; pulido el 30-12-2026 con la
// maqueta aprobada por el dueño: filtros, resumen, tabla y detalle).
//
// Todas las ventas de la cuenta en orden cronologico, sin importar el keko: un libro mayor
// para auditar. No reemplaza Inventario › Vendido (que sigue por keko).
//
//   - Los filtros, arriba y en una linea que se queda fija al bajar: buscar, rango de fechas,
//     kekos (menu con casillas), origen y «Con pérdida» con cuantas hay. «Limpiar» sale solo si
//     hay algo que limpiar. Se recuerdan en este equipo (la busqueda no). «Exportar CSV» de lo
//     filtrado va en la cabecera de la app (portal a #cab-acciones): en la de escritorio, el
//     «Guardar como» del sistema (electron/archivos.js) y «Mostrar»; en el navegador, una descarga.
//   - El resumen (Franja): la ganancia, sus barras por dia (por semana o por mes en rangos
//     largos; verde Sniper, azul manual, roja si perdio) y las cuentas. Al pasar por una barra,
//     toda la franja habla de ese dia; con un clic se queda fijo y el libro muestra solo ese dia.
//     Nada se mueve de sitio al recorrerlas.
//   - El libro, agrupado por dia: una linea por venta y, en el encabezado del dia, sus totales
//     bajo «Entró» y «Ganancia». La fila solo lleva nota si es rara (tradeo, sin lote). % ROI =
//     ganancia / costo, como en Mercadillo. Orden por hora, por lo que entró o por ganancia (clic
//     en el titulo; en esos dos, la primera columna dice tambien el dia). Los titulos y el dia se
//     quedan fijos bajo los filtros. Con la ventana angosta se ocultan Keko y Precio c/u (el keko
//     pasa bajo el nombre del furni). «Ver 60 más».
//   - Clic en una venta: los cinco datos que la fila no dice (core/historial.js, detalleVenta), con
//     «Ver en el Inventario» (Vendido, en el bloque de su keko y con el lote abierto) y «Deshacer
//     venta».
//   - El dinero, en creditos; en lingos, en el globo de cada cifra (data-tip).
//   - Las ventas «por asignar» del Sniper van en el libro, en azul, sin ganancia (no se sabe de
//     que lote salieron) y con «Asignar a un lote…». No suman dinero.
//   - En vivo: cuando el Sniper envia ventas, app.js recarga los datos y el libro se pone al
//     dia solo; las que acaban de llegar se iluminan un momento.
//
// Toda la logica (filas, filtros, orden, dias, metricas) vive en core/historial.js, probada
// contra la base: lo que se ve aqui cuadra al centimo con el Inventario y el Resumen.
// Barreras: la seccion (app.js), la franja, cada dia y cada venta.

import { h, useState, useMemo, useEffect, useRef, createPortal } from '../core/react.js';
import { API } from '../core/api.js';
import { fmtCr, fmtLg, fmtPct, fmtRoi } from '../core/format.js';
import { _submitGuard } from '../core/ui.js';
import { Ico } from '../componentes/iconos.js';
import { IconoFurni, EtiquetaLtd, Confirmar } from '../componentes/base.js';
import { AvatarKeko, Columnas, useAlineado } from '../componentes/BloquesKeko.js';
import { Barrera, Dibujar } from '../componentes/Barrera.js';
import { claveKeko } from '../core/kekos.js';
import { cifraDoble } from '../core/tablero.js';
import { horaDe } from '../core/ventas.js';
import {
  filasHistorial, filtrar, ordenar, porDia, metricas, kekosDe, leerFiltros, guardarFiltros, hayFiltros, limpiarFiltros,
  tituloDia, diaCorto, notaVenta, detalleVenta, hoyDe, sumarDias, serieDiaria, filasDePunto, marcasEje, csv, nombreCsv,
} from '../core/historial.js';

var RANGOS = [['hoy', 'Hoy'], ['7', '7 días'], ['30', '30 días'], ['mes', 'Este mes'], ['todo', 'Todo'], ['propio', 'Fechas…']];
var ORIGENES = [['todas', 'Todas'], ['sniper', 'Sniper'], ['manual', 'Manual']];
var TEXTO_ORDEN = { fecha: 'las más recientes primero', ganancia: 'por ganancia, de mayor a menor', entro: 'por lo que entró, de mayor a menor' };
var PAGINA = 60;
// Columnas del libro: [clave, titulo, ancho (null = Furni), orden al hacer clic]. Con poco ancho
// se quitan Keko y Precio c/u y las demas se ajustan (ANGOSTAS). Si el libro no va por fecha, la
// primera dice el dia y la hora (ANCHO_FECHA).
var COLUMNAS = [['hora', 'Hora', 70, 'fecha'], ['furni', 'Furni', null], ['keko', 'Keko', 146], ['cant', 'Cant.', 58],
  ['precio', 'Precio c/u', 100], ['entro', 'Entró', 92, 'entro'], ['ganancia', 'Ganancia', 104, 'ganancia'], ['roi', '% ROI', 84], ['origen', 'Origen', 116]];
var ANGOSTAS = { hora: 62, cant: 52, entro: 80, ganancia: 88, roi: 74, origen: 102 };
var ANCHO_FECHA = { completo: 112, angosto: 104 };
var DERECHA = { cant: true, precio: true, entro: true, ganancia: true, roi: true };
var MINIMO_COMPLETO = 960;
var SIN_VENTAS = [];

function signo(n) { return (n > 0 ? '+' : n < 0 ? '−' : '') + fmtCr(Math.abs(n)); }
function claseSigno(n) { return n > 0 ? 'pos' : n < 0 ? 'neg' : ''; }
function plu(n, uno, varios) { return fmtCr(n) + ' ' + (n === 1 ? uno : varios); }
// Un dinero en lingos, para su globo: «19,54 L», «+10,22 L».
function enL(cr, tasa, conSigno) { return cifraDoble(cr, { tasa: tasa, signo: conSigno }).secundaria.texto + ' L'; }

// Un dinero en creditos; en lingos, en su globo.
function Monto(props) {
  var v = props.valor;
  return h('span', { className: 'rz-n ' + (props.tono ? claseSigno(v) : ''), 'data-tip': enL(v, props.tasa, props.signo) },
    props.signo ? signo(v) : fmtCr(v), h('i', null, 'c'));
}

// ── El resumen: la ganancia, sus barras y las cuentas ──
var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
var ROTULO = { hoy: 'Ganancia de hoy', 7: 'Ganancia · últimos 7 días', 30: 'Ganancia · últimos 30 días', mes: 'Ganancia · este mes', todo: 'Ganancia · todo el historial' };
var VOLVER = { hoy: 'Volver a hoy', 7: 'Volver a los 7 días', 30: 'Volver a los 30 días', mes: 'Volver a este mes', todo: 'Volver a todo', propio: 'Volver a tus fechas' };
var ALTO_BARRAS = 92;
function delAl(p, ahora) { return ' ' + diaCorto(p.desde, ahora) + ' al ' + diaCorto(p.hasta, ahora); }
function tituloPunto(p, por, ahora) {
  if (por === 'dia') return tituloDia(p.desde, ahora);
  if (por === 'mes') { var m = MESES[Number(p.clave.slice(5, 7)) - 1]; return m.charAt(0).toUpperCase() + m.slice(1) + ' de ' + p.clave.slice(0, 4); }
  return 'Del' + delAl(p, ahora);
}

// Aparte del resto (con su propio estado) para que recorrer las barras solo la redibuje a ella.
function Franja(props) {
  var s = props.serie, por = s.por, periodo = props.periodo, ahora = props.ahora, tasa = props.tasa;
  var sA = useState(null); var activo = sA[0]; var setActivo = sA[1];
  useEffect(function () { setActivo(null); }, [s]);
  var p = activo !== null ? s.puntos[activo] || null : null;
  var deEse = useMemo(function () { return p ? metricas(filasDePunto(props.filas, p)) : null; }, [p, props.filas]);
  var m = deEse || props.m;

  // Escala: lo mas que gano un dia, arriba; lo mas que perdio, debajo de la linea base.
  var max = Math.max(1, Math.max.apply(null, s.puntos.map(function (q) { return Math.max(0, q.ganancia); })));
  var minNeg = Math.min(0, Math.min.apply(null, s.puntos.map(function (q) { return q.ganancia; })));
  var escala = ALTO_BARRAS / (max - minNeg);
  var base = -minNeg * escala;
  function elegido(q) { return !!periodo && periodo.desde === q.desde && periodo.hasta === q.hasta; }
  var rotulo = p ? tituloPunto(p, por, ahora)
    : periodo ? (periodo.desde === periodo.hasta ? tituloDia(periodo.desde, ahora) : 'Del' + delAl(periodo, ahora))
    : props.rango === 'propio' ? 'Ganancia · del' + delAl(s, ahora) : ROTULO[props.rango];

  function barra(q, i) {
    var vacio = !q.ventas && !q.porAsignar;
    var g = q.ganancia;
    // Un dia que gano: la barra mide lo que gano, repartida entre Sniper y manual; uno que
    // perdio: una barra roja hacia abajo.
    var positivos = Math.max(0, q.sniper) + Math.max(0, q.manual);
    var hs = g > 0 && positivos ? g * escala * Math.max(0, q.sniper) / positivos : 0;
    var hm = g > 0 && positivos ? g * escala * Math.max(0, q.manual) / positivos : 0;
    var hn = g < 0 ? -g * escala : 0;
    return h('button', { key: q.clave, type: 'button', className: 'h-barra' + (vacio ? ' vacia' : '') + ((p ? p === q : elegido(q)) ? ' foco' : ''), disabled: vacio,
        style: { paddingBottom: base, '--base': base + 'px' }, 'aria-pressed': elegido(q),
        'aria-label': tituloPunto(q, por, ahora) + ': ' + (vacio ? 'sin ventas' : signo(g) + ' c en ' + plu(q.ventas, 'venta', 'ventas')),
        onClick: function () { props.onElegir(elegido(q) ? null : { desde: q.desde, hasta: q.hasta }); },
        onMouseEnter: function () { setActivo(vacio ? null : i); },
        onFocus: function (e) { if (e.currentTarget.matches(':focus-visible')) setActivo(i); }, onBlur: function () { setActivo(null); } },
      hm ? h('div', { className: 'm tope', style: { height: hm } }) : null,
      hs ? h('div', { className: 's' + (hm ? '' : ' tope'), style: { height: hs } }) : null,
      hn ? h('div', { className: 'n', style: { bottom: base - hn, height: hn } }) : null);
  }
  function cuenta(titulo, valor, nota, clase) { return h('dl', { className: clase || null }, h('dt', null, titulo), h('dd', null, valor), h('small', null, nota)); }
  function monto(valor, conSigno) { return h(Monto, { valor: valor, signo: conSigno, tasa: tasa }); }

  var n = s.puntos.length;
  return h('div', { className: 'h-res' }, h('div', { className: 'h-res-in' + (p || periodo ? ' vivo' : '') },
    h('div', { role: 'status' },
      h('h2', { className: 'h-rotulo' }, h('span', null, rotulo),
        !p && periodo ? h('button', { type: 'button', onClick: function () { props.onElegir(null); }, 'aria-label': VOLVER[props.rango], 'data-tip': VOLVER[props.rango] }, h(Ico, { name: 'x', size: 12, sw: 2.4 })) : null),
      h('div', { className: 'h-cifra' }, h(Monto, { valor: m.ganancia, signo: true, tono: true, tasa: tasa })),
      h('p', { className: 'h-frase' }, m.ventas ? [h('b', { key: 'v' }, fmtCr(m.ventas)), m.ventas === 1 ? ' venta' : ' ventas'] : 'Sin ventas',
        m.margen === null ? null : [' con un margen del ', h('b', { key: 'm' }, fmtPct(m.margen))],
        m.porAsignar ? h('span', { className: 'txt-azul', 'data-tip': 'Ventas del Sniper que aún no tienen lote: no suman en los totales' }, ' · ' + m.porAsignar + ' por asignar') : null)),
    h('div', { onMouseLeave: function () { setActivo(null); } },
      h('div', { className: 'h-barras' }, h('div', { className: 'h-base', style: { bottom: base } }), s.puntos.map(barra)),
      h('div', { className: 'h-ejes', 'aria-hidden': true }, marcasEje(n).map(function (i) {
        var q = s.puntos[i];
        return h('span', { key: i, className: i === 0 ? 'pri' : i === n - 1 ? 'ult' : null, style: { left: (i + 0.5) / n * 100 + '%' } },
          por === 'mes' ? MESES[Number(q.clave.slice(5, 7)) - 1].slice(0, 3) : diaCorto(q.desde, ahora));
      }))),
    h('div', { className: 'h-cuentas' },
      // En este orden (pedido del dueño): la cuenta que lleva a la ganancia y, al lado, quien la hizo.
      cuenta('Vendiste', plu(m.unidades, 'unidad', 'unidades'), plu(m.furnis, 'furni distinto', 'furnis distintos')),
      cuenta('Costó', monto(m.costo), 'lo que vendiste'),
      cuenta('Entró', monto(m.entro), 'ya sin la comisión'),
      cuenta('Comisión', monto(m.comision), 'para el mercadillo'),
      cuenta('Ganancia', h(Monto, { valor: m.ganancia, signo: true, tono: true, tasa: tasa }), 'entró − costó'),
      cuenta('Sniper', monto(m.sniper.ganancia, true), plu(m.sniper.ventas, 'venta', 'ventas'), 's'),
      cuenta('Manual', monto(m.manual.ganancia, true), plu(m.manual.ventas, 'venta', 'ventas'), 'm'),
      h('div', { className: 'mejor' }, m.mejor ? h(IconoFurni, { classname: m.mejor.classname, revision: m.mejor.revision, size: 36 }) : null,
        h('dl', null, h('dt', null, 'Mejor furni'), h('dd', { title: m.mejor ? m.mejor.nombre : null }, m.mejor ? m.mejor.nombre : '—'),
          h('small', null, m.mejor ? [h(Monto, { key: 'g', valor: m.mejor.ganancia, signo: true, tasa: tasa }), ' en ' + plu(m.mejor.ventas, 'venta', 'ventas')] : ' '))))));
}

export function HistorialView(props) {
  var compras = props.compras || [];
  var tasa = props.tasa;
  var listaKekos = props.kekos && props.kekos.disponible ? props.kekos.kekos || [] : [];
  var sF = useState(function () { return leerFiltros(); }); var filtros = sF[0]; var setFiltros = sF[1];
  var sA = useState(null); var abierta = sA[0]; var setAbierta = sA[1];
  var sM = useState(PAGINA); var mostrar = sM[0]; var setMostrar = sM[1];
  var sD = useState(false); var menuKekos = sD[0]; var setMenuKekos = sD[1];
  var sC = useState(null); var confirmacion = sC[0]; var setConfirmacion = sC[1];
  var sE = useState(false); var enviando = sE[0]; var setEnviando = sE[1];
  var sB = useState(null); var barraFiltros = sB[0]; var setBarraFiltros = sB[1];
  var sH = useState(60); var altoFiltros = sH[0]; var setAltoFiltros = sH[1];
  // El hueco de la cabecera de la app para «Exportar CSV»: ya existe cuando esta vista se monta.
  var sP = useState(null); var hueco = sP[0]; var setHueco = sP[1];
  useEffect(function () { setHueco(document.getElementById('cab-acciones')); }, []);
  var refMenu = useRef(null);
  // En vivo: las ventas que aparecen mientras miras se iluminan un momento.
  var vistas = useRef(null);
  var sN = useState(null); var nuevas = sN[0]; var setNuevas = sN[1];
  var ancho = useAlineado(MINIMO_COMPLETO);
  var compacto = !ancho.alineado;
  var ahora = Date.now();

  // Desde el Resumen (v2.0.0): su periodo y su keko; con `periodo`, el dia (o la semana) de una
  // barra del grafico; con `q`, un furni. Se aplica una vez por clic (`vez`).
  useEffect(function () {
    var a = props.abrir;
    if (!a) return;
    setFiltros(function (f) {
      return Object.assign({}, f, { rango: a.rango || f.rango, periodo: a.periodo || null, kekos: Array.isArray(a.kekos) ? a.kekos : [], q: a.q || '' });
    });
    setMostrar(PAGINA);
    setAbierta(null);
  }, [props.abrir && props.abrir.vez]);
  // Los filtros que dejaste se recuerdan en este equipo (no la busqueda ni el dia elegido).
  useEffect(function () { guardarFiltros(filtros); }, [filtros.rango, filtros.desde, filtros.hasta, (filtros.kekos || []).join('|'), filtros.origen, filtros.perdida, filtros.orden]);
  // Lo alto de la barra de filtros: los titulos y los dias se quedan fijos justo debajo.
  useEffect(function () {
    if (!barraFiltros) return undefined;
    // Se mide ya (el observador no avisa mientras la ventana no se dibuja) y en cada cambio.
    setAltoFiltros(barraFiltros.offsetHeight);
    if (!window.ResizeObserver) return undefined;
    var ro = new ResizeObserver(function () { setAltoFiltros(barraFiltros.offsetHeight); });
    ro.observe(barraFiltros);
    return function () { ro.disconnect(); };
  }, [barraFiltros]);
  // El menu de kekos se cierra al hacer clic fuera o con Esc.
  useEffect(function () {
    if (!menuKekos) return undefined;
    function fuera(e) { if (refMenu.current && !refMenu.current.contains(e.target)) setMenuKekos(false); }
    function tecla(e) { if (e.key === 'Escape') setMenuKekos(false); }
    document.addEventListener('mousedown', fuera);
    document.addEventListener('keydown', tecla);
    return function () { document.removeEventListener('mousedown', fuera); document.removeEventListener('keydown', tecla); };
  }, [menuKekos]);

  // Las ventas por asignar: solo con la migracion 20261015000000 (si no, ninguna).
  var porAsignar = props.porAsignar && props.porAsignar.disponible ? props.porAsignar.ventas || [] : SIN_VENTAS;
  var filas = useMemo(function () { return filasHistorial(compras, porAsignar, props.furnis || []); }, [compras, porAsignar, props.furnis]);
  var filtradas = useMemo(function () { return filtrar(filas, filtros, Date.now()); }, [filas, filtros]);
  // El grafico ve todos los dias del rango (sin el dia elegido en el, para poder cambiarlo).
  var delRango = useMemo(function () { return filtros.periodo ? filtrar(filas, Object.assign({}, filtros, { periodo: null }), Date.now()) : filtradas; }, [filas, filtros, filtradas]);
  var serie = useMemo(function () { return serieDiaria(delRango, Object.assign({}, filtros, { periodo: null }), Date.now()); }, [delRango, filtros]);
  var conPerdida = useMemo(function () { return filtradas.filter(function (x) { return x.ganancia !== null && x.ganancia < 0; }).length; }, [filtradas]);
  useEffect(function () {
    var actuales = filas.map(function (x) { return x.clave; });
    if (vistas.current) {
      var llegaron = actuales.filter(function (c) { return !vistas.current.has(c); });
      if (llegaron.length) setNuevas(new Set(llegaron));
    }
    vistas.current = new Set(actuales);
  }, [filas]);
  useEffect(function () {
    if (!nuevas) return undefined;
    var t = setTimeout(function () { setNuevas(null); }, 3000);
    return function () { clearTimeout(t); };
  }, [nuevas]);
  var ordenadas = useMemo(function () { return ordenar(filtradas, filtros.orden); }, [filtradas, filtros.orden]);
  var m = useMemo(function () { return metricas(filtradas); }, [filtradas]);
  var kekosLista = useMemo(function () { return kekosDe(filas); }, [filas]);
  var hayVentas = filas.length > 0;
  var porFecha = filtros.orden === 'fecha';
  var limpiable = hayFiltros(filtros);

  // Siempre sobre los filtros mas recientes (dos clics seguidos no se pisan).
  function cambiar(parche) {
    setFiltros(function (f) { return Object.assign({}, f, typeof parche === 'function' ? parche(f) : parche); });
    setMostrar(PAGINA);
  }
  function limpiar() { cambiar(limpiarFiltros); }
  function elegirRango(r) {
    cambiar(function (f) {
      var parche = { rango: r, periodo: null };
      // «Fechas…» la primera vez: las dos ultimas semanas.
      if (r === 'propio' && !f.desde && !f.hasta) { parche.hasta = hoyDe(); parche.desde = sumarDias(parche.hasta, -13); }
      return parche;
    });
  }
  function alternarKeko(clave) {
    cambiar(function (f) {
      var ks = f.kekos || [];
      return { kekos: ks.indexOf(clave) !== -1 ? ks.filter(function (x) { return x !== clave; }) : ks.concat([clave]) };
    });
  }

  // El keko de una venta como lo muestran los bloques del Inventario.
  function kekoDe(nombre) {
    if (!nombre) return { nombre: null, origen: 'sin' };
    var k = listaKekos.find(function (x) { return claveKeko(x.nombre) === claveKeko(nombre); });
    return { nombre: nombre, origen: k ? k.origen : 'manual', snipers: k ? k.snipers : null };
  }
  function nombreKeko(k) { return k.origen === 'sin' ? 'Sin keko' : k.nombre; }
  function sniperDe(nombre) { var k = kekoDe(nombre); return k.snipers && k.snipers.length ? k.snipers.join(', ') : null; }

  function deshacer(x) {
    var l = x.lote;
    setConfirmacion({ titulo: 'Deshacer la venta', icono: 'undo', textoBoton: 'Deshacer venta', peligro: true,
      mensaje: h('span', null, '¿Deshacer la venta de ', h('b', null, x.cantidad + ' × ' + x.nombre), ' (lote Nº ' + l.id + ')? Las unidades vuelven a Publicado o a Comprado.',
        x.origen === 'sniper' ? h('span', { className: 'suave' }, ' La registró el Sniper: si la deshaces, no la vuelve a enviar.') : null),
      accion: function () {
        return API.post('/api/compras/' + l.id + '/revertir', {}).then(function (r) {
          if (r) { setAbierta(null); props.onCambio(r.fusionada ? 'Venta deshecha: las unidades volvieron a su lote' : 'Venta deshecha'); }
        });
      } });
  }
  // «Exportar CSV» de lo filtrado, en el orden del libro.
  function exportar() {
    var texto = csv(ordenadas);
    var nombre = nombreCsv();
    var n = plu(ordenadas.length, 'venta', 'ventas');
    var api = window.electronAPI;
    if (api && api.guardarCsv) {
      api.guardarCsv(nombre, texto).then(function (r) {
        if (r) props.onAviso('Guardado ' + r.nombre + ' con ' + n, { texto: 'Mostrar', fn: function () { api.mostrarArchivo(r.ruta); } });
      }).catch(function (e) { props.onError('No se pudo guardar el CSV: ' + (e && e.message ? e.message : e)); });
      return;
    }
    var url = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    props.onAviso('Descargado ' + nombre + ' con ' + n + ' (lo que ves filtrado)');
  }
  function ejecutar(accion) {
    _submitGuard(enviando, setEnviando, function () { return accion().then(function () { setConfirmacion(null); }); });
  }

  var columnas = COLUMNAS.filter(function (c) { return !compacto || (c[0] !== 'keko' && c[0] !== 'precio'); }).map(function (c) {
    if (c[0] === 'hora' && !porFecha) return ['hora', 'Fecha', compacto ? ANCHO_FECHA.angosto : ANCHO_FECHA.completo, 'fecha'];
    return compacto && ANGOSTAS[c[0]] ? [c[0], c[1], ANGOSTAS[c[0]], c[3]] : c;
  });
  var nCol = columnas.length;

  // ── Una venta (y su detalle, si esta abierta), dentro de su barrera ──
  function filasVenta(x) {
    var abiertaEsta = abierta === x.clave;
    var k = kekoDe(x.keko);
    var asignar = x.tipo === 'por_asignar';
    var nota = [compacto ? nombreKeko(k) : null, notaVenta(x)].filter(Boolean).join(' · ');
    // Lo que pago el comprador por unidad, siempre en creditos (un tradeo en lingos lo dice su nota).
    var precio = x.precio === null ? null : x.moneda === 'lingos' ? (x.cantidad ? x.entro / x.cantidad : 0) : x.precio;
    var celdas = {
      hora: h('td', { key: 'hora' }, !porFecha && x.dia ? h('span', { className: 'h-dia-corto' }, diaCorto(x.dia, ahora)) : null,
        x.conHora ? h('span', { className: 'h-hora' }, horaDe(x.momento))
          : h('span', { className: 'h-hora sin', 'data-tip': x.registro === 'excel' ? 'Importada del Excel: sin fecha ni hora' : 'Registrada a mano antes de la 1.9.0: solo se sabe el día' }, x.dia ? 'sin hora' : 'sin fecha')),
      furni: h('td', { key: 'furni' }, h('div', { className: 'furni' },
        h(IconoFurni, { classname: x.classname, revision: x.revision, size: 32 }),
        h('div', { style: { minWidth: 0 } },
          h('div', { className: 'furni-linea' }, h('span', { className: 'furni-nombre', title: x.nombre }, x.nombre), x.numero_ltd ? h(EtiquetaLtd, { numero: x.numero_ltd }) : null),
          nota ? h('div', { className: 'furni-sub' }, nota) : null))),
      keko: h('td', { key: 'keko' }, h('span', { className: 'h-keko' }, h(AvatarKeko, { keko: k, tam: 20 }), h('span', null, nombreKeko(k)))),
      cant: h('td', { key: 'cant', className: 'r mono ' + (x.cantidad === 1 ? 'tenue' : 'h-varias') }, x.cantidad),
      precio: h('td', { key: 'precio', className: 'r mono', 'data-tip': precio === null ? null : enL(precio, tasa) }, precio === null ? '—' : fmtLg(precio)),
      entro: h('td', { key: 'entro', className: 'r mono' + (asignar ? ' tenue' : ''),
        'data-tip': enL(x.entro, tasa) + ' · ' + (asignar ? 'sin lote todavía: no suma en los totales' : x.mercadillo ? 'ya sin ' + fmtCr(x.comision) + ' c de comisión' : 'sin comisión') }, fmtCr(x.entro)),
      ganancia: h('td', { key: 'ganancia', className: 'r mono ' + claseSigno(x.ganancia), 'data-tip': x.ganancia === null ? null : enL(x.ganancia, tasa, true) },
        x.ganancia === null ? h('span', { className: 'tenue' }, '—') : signo(x.ganancia)),
      roi: h('td', { key: 'roi', className: 'r mono ' + claseSigno(x.ganancia) }, x.margen === null ? h('span', { className: 'tenue' }, '—') : fmtRoi(x.margen)),
      origen: h('td', { key: 'origen' }, asignar
        ? h('span', { className: 'tag tag-asignar', title: 'Venta del Sniper que aún no tiene lote' }, h(Ico, { name: 'radar', size: 11 }), 'Por asignar')
        : h('span', { className: 'h-origen' }, h('i', { className: x.origen === 'sniper' ? 's' : 'm' }), x.origen === 'sniper' ? 'Sniper' : 'Manual')),
    };
    var tr = [h('tr', { key: x.clave, className: 'fila venta' + (asignar ? ' asignar' : '') + (abiertaEsta ? ' abierta' : '') + (nuevas && nuevas.has(x.clave) ? ' nueva' : ''),
        onClick: function () { setAbierta(abiertaEsta ? null : x.clave); } },
      columnas.map(function (c) { return celdas[c[0]]; }))];
    // El detalle: una celda vacia bajo la hora y el resto, justo bajo el nombre del furni.
    if (abiertaEsta) tr.push(h('tr', { key: x.clave + '-d', className: 'h-det' + (asignar ? ' asignar' : '') }, h('td', null),
      h('td', { colSpan: nCol - 1 }, h('div', { className: 'md h-md' }, asignar ? detallePorAsignar(x) : detalleDe(x)))));
    return tr;
  }

  function dato(d) {
    return h('dl', { key: d.clave, 'data-tip': d.cr !== undefined && d.cr !== null ? enL(d.cr, tasa) : d.ayuda || null }, h('dt', null, d.titulo),
      h('dd', null, d.cr === undefined ? d.texto : d.cr === null ? '—' : [fmtLg(d.cr), h('i', { key: 'c' }, 'c')], d.nota ? h('small', null, d.nota) : null));
  }
  function detalleDe(x) {
    var l = x.lote;
    return [
      detalleVenta(x, sniperDe(x.keko)).map(dato),
      h('div', { key: 'enlaces', className: 'md-enl' },
        h('button', { type: 'button', onClick: function (e) { e.stopPropagation(); props.onVerEnInventario(l); }, 'data-tip': 'Abre Inventario › Vendido con este lote abierto' }, 'Ver en el Inventario'),
        h('button', { type: 'button', className: 'neg', onClick: function (e) { e.stopPropagation(); deshacer(x); }, disabled: enviando }, 'Deshacer venta')),
      l.notas ? h('p', { key: 'notas', className: 'md-notas' }, 'Notas: ' + l.notas) : null,
    ];
  }
  // Una venta del Sniper sin lote: por que, y «Asignar a un lote…» (el mismo modal de Inventario
  // › Por asignar; si no hay lote posible, alli se puede descartar).
  function detallePorAsignar(x) {
    return [
      h('dl', { key: 'motivo', className: 'h-motivo' }, h('dt', null, 'Por qué no se asignó'), h('dd', null, x.motivo || 'No se encontró un lote publicado con el que casar.')),
      dato({ clave: 'comision', titulo: 'Comisión', cr: x.comision }),
      dato({ clave: 'registro', titulo: 'La registró', texto: 'El Sniper', nota: sniperDe(x.keko) }),
      h('button', { key: 'asignar', className: 'btn btn-chico btn-verde', onClick: function (e) { e.stopPropagation(); props.onAsignarVenta(x.venta); } }, 'Asignar a un lote…'),
    ];
  }

  // ── El libro ──
  function ventaConBarrera(x) {
    var asignar = x.tipo === 'por_asignar';
    return h(Barrera, { key: x.clave, tipo: 'fila', columnas: nCol, etiqueta: (asignar ? 'La venta por asignar Nº ' : 'La venta del lote Nº ') + x.id, donde: 'Historial › ' + (asignar ? 'por asignar' : 'venta') + ' Nº ' + x.id, onVerErrores: props.onVerErrores },
      h(Dibujar, { dibujar: function () { return filasVenta(x); } }));
  }
  function encabezadoDia(d) {
    return h('tr', { key: 'cab', className: 'h-dia' },
      h('td', { colSpan: nCol - 4 }, h('div', { className: 'h-dia-in' }, h('b', null, d.dia ? tituloDia(d.dia, ahora) : 'Sin fecha · importadas del Excel'),
        h('span', { className: 'tenue' }, plu(d.ventas, 'venta', 'ventas')), d.porAsignar ? h('span', { className: 'txt-azul' }, d.porAsignar + ' por asignar') : null)),
      h('td', { className: 'r mono', 'data-tip': 'Lo que entró ese día · ' + enL(d.entro, tasa) }, fmtCr(d.entro)),
      h('td', { className: 'r mono ' + claseSigno(d.ganancia), 'data-tip': 'La ganancia de ese día · ' + enL(d.ganancia, tasa, true) }, signo(d.ganancia)),
      h('td', { colSpan: 2 }));
  }
  var visibles = ordenadas.slice(0, mostrar);
  var faltan = ordenadas.length - visibles.length;
  var cuerpo;
  if (porFecha) {
    // Por dia: los subtotales son del dia entero, aunque se vean solo las primeras.
    var restantes = mostrar;
    cuerpo = [];
    porDia(ordenadas).forEach(function (d) {
      if (restantes <= 0) return;
      var aqui = d.filas.slice(0, restantes);
      restantes -= aqui.length;
      cuerpo.push(h(Barrera, { key: 'd' + (d.dia || 'sin'), tipo: 'fila', columnas: nCol, etiqueta: 'El día ' + (d.dia || 'sin fecha'), donde: 'Historial › ' + (d.dia || 'sin fecha'), onVerErrores: props.onVerErrores },
        h(Dibujar, { dibujar: function () { return [encabezadoDia(d)].concat(aqui.map(ventaConBarrera)); } })));
    });
  } else {
    cuerpo = visibles.map(ventaConBarrera);
  }

  // ── Los filtros (fijos al bajar) ──
  function pestana(clave, on, texto, fn, extra) { return h('button', Object.assign({ key: clave, type: 'button', 'aria-pressed': on, onClick: fn }, extra), texto); }
  function fecha(cual, etiqueta, limites) {
    return h('input', Object.assign({ type: 'date', className: 'inp h-fecha', 'aria-label': etiqueta, value: filtros[cual] || '',
      onChange: function (e) { var p = { periodo: null }; p[cual] = e.target.value || null; cambiar(p); } }, limites));
  }
  function menuDeKekos() {
    var elegidos = filtros.kekos || [];
    var uno = elegidos.length === 1 ? kekosLista.find(function (k) { return k.clave === elegidos[0]; }) : null;
    var texto = !elegidos.length ? 'Todos los kekos' : elegidos.length > 1 ? elegidos.length + ' kekos' : elegidos[0] ? (uno ? uno.nombre : elegidos[0]) : 'Sin keko';
    return h('div', { className: 'h-drop', ref: refMenu },
      h('button', { type: 'button', className: 'h-menu' + (elegidos.length ? ' on' : ''), 'aria-expanded': menuKekos, onClick: function () { setMenuKekos(!menuKekos); } }, texto, h(Ico, { name: 'chevdown', size: 12 })),
      menuKekos ? h('div', { className: 'h-drop-menu' },
        kekosLista.map(function (k) {
          return h('label', { key: k.clave || '(sin)', className: 'h-drop-op' },
            h('input', { type: 'checkbox', checked: elegidos.indexOf(k.clave) !== -1, onChange: function () { alternarKeko(k.clave); } }),
            h(AvatarKeko, { keko: kekoDe(k.nombre), tam: 22 }),
            h('span', { className: 'h-drop-nom' }, k.clave ? k.nombre : 'Sin keko'),
            h('span', { className: 'h-drop-n mono' }, k.ventas));
        }),
        h('div', { className: 'h-drop-pie' },
          h('button', { onClick: function () { cambiar({ kekos: [] }); } }, 'Todos'),
          h('button', { onClick: function () { setMenuKekos(false); } }, 'Listo'))) : null);
  }
  function barraDeFiltros() {
    var raya = h('span', { className: 'h-raya' });
    return h('div', { className: 'h-filtros' + (compacto || filtros.rango === 'propio' ? ' h-ang' : ''), ref: setBarraFiltros },
      h('label', { className: 'h-buscar' }, h(Ico, { name: 'search', size: 15 }),
        h('input', { className: 'inp', placeholder: 'Buscar furni', 'aria-label': 'Buscar furni', value: filtros.q || '', onChange: function (e) { cambiar({ q: e.target.value }); } })),
      h('div', { className: 'rz-tabs', role: 'group', 'aria-label': 'Período' }, RANGOS.map(function (r) { return pestana(r[0], filtros.rango === r[0], r[1], function () { elegirRango(r[0]); }); })),
      filtros.rango === 'propio' ? h('span', { className: 'h-propio' }, fecha('desde', 'Desde', { max: filtros.hasta || undefined }), 'a', fecha('hasta', 'Hasta', { min: filtros.desde || undefined })) : null,
      raya, menuDeKekos(), raya,
      h('div', { className: 'rz-tabs', role: 'group', 'aria-label': 'Origen' }, ORIGENES.map(function (o) { return pestana(o[0], filtros.origen === o[0], o[1], function () { cambiar({ origen: o[0] }); }); })),
      raya,
      h('div', { className: 'rz-tabs h-perdida' }, pestana('perdida', !!filtros.perdida, ['Con pérdida', h('small', { key: 'n' }, fmtCr(conPerdida))], function () { cambiar({ perdida: !filtros.perdida }); },
        { disabled: !conPerdida && !filtros.perdida, 'data-tip': conPerdida ? null : 'Ninguna venta de este filtro dejó pérdida' })),
      limpiable ? h('button', { type: 'button', className: 'h-limpiar', onClick: limpiar }, 'Limpiar') : null);
  }

  return h('div', { className: 'contenedor fade-in historial', style: { '--alto-filtros': altoFiltros + 'px' } },
    hueco && hayVentas ? createPortal(h('button', { type: 'button', className: 'h-csv', onClick: exportar, disabled: !ordenadas.length,
      'data-tip': 'Guarda en un archivo para Excel las ' + plu(ordenadas.length, 'venta', 'ventas') + ' de este filtro' }, h(Ico, { name: 'download', size: 14 }), 'Exportar CSV'), hueco) : null,
    hayVentas ? barraDeFiltros() : null,
    hayVentas ? h(Barrera, { tipo: 'bloque', etiqueta: 'El resumen', donde: 'Historial › resumen', onVerErrores: props.onVerErrores },
      h(Franja, { m: m, serie: serie, filas: delRango, periodo: filtros.periodo, rango: filtros.rango, ahora: ahora, tasa: tasa, onElegir: function (p) { cambiar({ periodo: p }); } })) : null,

    // ── El libro ──
    h('div', { className: 'h-libro', ref: ancho.ref },
      !ordenadas.length
        ? h('div', { className: 'vacio' }, h(Ico, { name: hayVentas ? 'search' : 'recibo', size: 22, color: 'var(--text3)' }),
            h('div', { style: { marginTop: 6 } }, hayVentas ? 'Ninguna venta con estos filtros.' : 'Aún no hay ventas. Cuando vendas algo (o lo registre el Sniper), aparecerá aquí.'),
            limpiable ? h('button', { className: 'btn btn-chico', style: { marginTop: 10 }, onClick: limpiar }, 'Limpiar filtros') : null)
        : h('table', { className: 'tabla h-tabla' + (compacto ? ' h-ang' : '') },
            h(Columnas, { anchos: columnas.map(function (c) { return c[2]; }) }),
            h('thead', null, h('tr', null, columnas.map(function (c) {
              var r = !!DERECHA[c[0]];
              if (!c[3]) return h('th', { key: c[0], className: r ? 'r' : null }, c[1]);
              var on = filtros.orden === c[3];
              return h('th', { key: c[0], className: 'h-orden' + (on ? ' on' : '') + (r ? ' r' : ''), onClick: function () { cambiar({ orden: c[3] }); },
                title: on ? null : 'Ordenar ' + TEXTO_ORDEN[c[3]], 'aria-sort': on ? 'descending' : 'none' }, c[1] + (on ? ' ↓' : ''));
            }))),
            h('tbody', null, cuerpo)),
      ordenadas.length ? h('div', { className: 'h-mas' }, 'Mostrando ' + fmtCr(visibles.length) + ' de ' + fmtCr(ordenadas.length),
        faltan > 0 ? h('button', { className: 'btn btn-chico', onClick: function () { setMostrar(mostrar + PAGINA); } }, 'Ver ' + Math.min(PAGINA, faltan) + ' más') : null) : null),
    confirmacion ? h(Confirmar, Object.assign({}, confirmacion, { enviando: enviando,
      onClose: function () { setConfirmacion(null); }, onConfirmar: function () { ejecutar(confirmacion.accion); } })) : null);
}
