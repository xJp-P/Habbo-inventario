// public/js/vistas/Auditoria.js — bandeja de auditoria: compara el inventario de Habbo
// que envia cada sniper (uno por keko) con lo que la app tiene EN MANO en ese keko, y
// muestra SOLO las diferencias para resolverlas rapido.
//
// La base calcula todo en vivo contra la ultima foto (funcion auditoria_inventario), asi
// que al resolver una diferencia la fila desaparece sin esperar otro escaneo:
//   sobrante       en Habbo hay mas: son de este keko (lotes sin asignar), vinieron de
//                  otro keko, entrada con costo o «Quitar de la auditoria» (no es mercancia)
//   faltante       la app tiene de mas: las vendi, estan en otro keko o borrar
//   ltd            misma cantidad pero otro numero de serie: corregir el numero
//   sin_keko       cuadra en este keko, pero sobran unidades sin keko asignado (del Excel
//                  o de antes de la auditoria): estan en otro keko o ya no existen
//   no_registrado  furnis de Habbo que la app no tiene (decoracion, regalos, un tradeo sin
//                  registrar): lista plegada con agregar o quitar de la auditoria
// Una exclusion vale mientras las cantidades de ese furni no cambien.
//
// Costos del Sniper (v1.3.0, migracion 20261009000000): si el Sniper sabe lo que costo un
// furni (su cartera, FIFO), la foto lo trae y la entrada de un sobrante o de un furni no
// registrado lo propone: cantidad y costo ya puestos, y aviso si el costo es un promedio.
// Desde la v1.4.0 (migracion 20261010000000) cada costo distinto llega como un tramo
// aparte: una linea por tramo, cada una con su propia entrada a su costo exacto.
//
// Lo que vuelve del Mercadillo (v1.10.0, migracion 20261017000000; maqueta del 08-10-2026,
// decisiones 4 a 6): lo que caduco (7 dias) en un keko con Sniper vuelve solo a Comprado
// cuando la foto lo trae en la mano, y la tarjeta lo dice en una linea verde («Ver en
// Comprado»). Lo demas (lo que retiraste en Habbo sin que el Sniper lo viera, o lo publicado
// sin keko) sale en el sobrante como «Puede ser lo que tenias publicado»: «Volvió del
// Mercadillo» lo devuelve, tras una confirmacion, hasta lo que sobra en la foto.
//
// Con la foto del Mercadillo (v2.2.0, migracion 20261021000000; maqueta del 21-12-2026) cada
// furni sigue saliendo UNA vez, con sus dos cuentas: en la mano y a la venta. Lo que el
// Mercadillo explica va dentro de su tarjeta; lo que solo difiere alli, en su propia seccion; lo
// recien movido, en gris, hasta que llegue la foto que lo aclare. Las piezas estan en
// componentes/AuditoriaMercadillo.js y las reglas en backend/core/auditoria.js. Sin esa foto,
// todo como antes.

import { h, useState, useEffect } from '../core/react.js';
import { API } from '../core/api.js';
import { _submitGuard } from '../core/ui.js';
import { fmtHace, leerNumero, fmtLg } from '../core/format.js';
import { tramosDelSniper, porRegistrar, mismoCosto, textoCosto } from '../core/costos.js';
import { NombreFurni, IconoFurni, SelectorMoneda, Confirmar, EtiquetaLtd, EtiquetaCaducada } from '../componentes/base.js';
import { FotosAuditoria, Cuentas, CajaMercadillo, LineaAclarando, Aclarandose, otroDato } from '../componentes/AuditoriaMercadillo.js';
import { ordenDevolver, restante, textoTiempo } from '../core/caducidad.js';
import { sinExplicar } from '../core/auditoria.js';
import { Ico } from '../componentes/iconos.js';

function clave(f) { return f.tipo + ':' + f.sprite_id; }
function unidades(n) { return n + (n === 1 ? ' unidad' : ' unidades'); }
// Singular o plural segun la cantidad: pl(1, 'furni', 'furnis') -> 'furni'.
function pl(n, singular, plural) { return n === 1 ? singular : plural; }

function Chip(props) {
  return h('span', { className: 'tag ' + props.clase, style: { fontSize: 12 } }, props.children);
}

// Formulario en linea dentro de una fila.
function Formulario(props) {
  return h('div', { className: 'aud-form' }, props.children,
    h('div', { style: { display: 'flex', gap: 6, marginLeft: 'auto' } },
      h('button', { className: 'btn btn-chico', onClick: props.onCancelar }, 'Cancelar'),
      h('button', { className: 'btn btn-chico btn-verde', onClick: props.onGuardar, disabled: props.enviando }, props.textoGuardar || 'Guardar')));
}

function Campo(props) {
  return h('label', { className: 'aud-campo' }, h('span', null, props.l), props.children);
}

// Entrada con costo (sobrante de un furni conocido, o furni no registrado). Desde la linea
// de un tramo del Sniper llega con su cantidad y su costo; si no, con lo que sobra sin costo.
function FormEntrada(props) {
  var f = props.fila;
  var nuevos = f.ltds_nuevos || [];
  var tramo = props.tramo;
  var sC = useState(String(nuevos.length ? 1 : props.cantidad)); var cant = sC[0]; var setCant = sC[1];
  var sP = useState(tramo ? textoCosto(tramo.costo) : ''); var precio = sP[0]; var setPrecio = sP[1];
  var sM = useState('creditos'); var moneda = sM[0]; var setMoneda = sM[1];
  var sL = useState(nuevos.length ? String(nuevos[0]) : ''); var ltd = sL[0]; var setLtd = sL[1];
  function guardar() {
    var c = leerNumero(cant); var p = leerNumero(precio);
    if (!c || c < 1 || c > f.diferencia) { props.onError('La cantidad debe estar entre 1 y ' + f.diferencia + '.'); return; }
    if (p === null || isNaN(p) || p < 0) { props.onError('Escribe el costo por unidad (0 si fue un regalo).'); return; }
    // El costo de un tramo vale para sus unidades, no para mas.
    if (tramo && moneda === 'creditos' && mismoCosto(p, tramo.costo) && (ltd ? 1 : c) > tramo.unidades) {
      props.onError('El Sniper conoce ese costo solo para ' + unidades(tramo.unidades) + ': registra ' + pl(tramo.unidades, 'esa', 'esas') +
        ' con ese costo y las demás aparte, con el suyo.');
      return;
    }
    props.onEnviar('/api/auditoria/entrada', {
      furni_id: f.furni_id || null, sprite_id: f.sprite_id, tipo: f.tipo, keko: props.keko,
      cantidad: ltd ? 1 : c, precio: p, moneda: moneda, numero_ltd: ltd || null,
    }, (props.nombre) + ': entrada de ' + unidades(ltd ? 1 : c) + ' en ' + props.keko);
  }
  return h(Formulario, { onCancelar: props.onCerrar, onGuardar: guardar, enviando: props.enviando, textoGuardar: 'Registrar entrada' },
    nuevos.length ? h(Campo, { l: 'Número LTD' },
      h('select', { className: 'inp', value: ltd, onChange: function (e) { setLtd(e.target.value); } },
        nuevos.map(function (n) { return h('option', { key: n, value: String(n) }, '#' + n); }))) :
      h(Campo, { l: 'Cantidad' }, h('input', { className: 'inp inp-num', style: { width: 80 }, value: cant, inputMode: 'numeric', onChange: function (e) { setCant(e.target.value); } })),
    h(Campo, { l: 'Costo c/u' }, h('input', { className: 'inp inp-num', style: { width: 110 }, value: precio, autoFocus: true, placeholder: '0', inputMode: 'decimal', onChange: function (e) { setPrecio(e.target.value); } })),
    h(Campo, { l: 'Moneda' }, h(SelectorMoneda, { valor: moneda, onChange: setMoneda })));
}

// Una linea de la lista de costos de un sobrante: un tramo del Sniper (unidades y costo
// exacto) o lo que sobra sin costo conocido, con su propia entrada debajo al abrirla.
function LineaTramo(props) {
  var t = props.tramo;
  return h('div', null,
    h('div', { className: 'aud-tramo' + (t ? '' : ' sin-costo') },
      h('span', { className: 'aud-tramo-txt' }, h('b', null, unidades(props.unidades)),
        t ? [' a ', h('b', { key: 'c', className: 'mono' }, fmtLg(t.costo) + ' c'), ' por unidad'] : ' sin costo conocido'),
      t && t.medio ? h('span', { className: 'tag tag-ambar', title: 'Lotes comprados a precios distintos: el costo es su promedio, tomados en el orden en que se compraron' },
        h(Ico, { name: 'alert', size: 11 }), 'El precio es un promedio calculado (FIFO)') : null,
      h('button', { className: 'btn btn-chico' + (props.abierto ? ' activo' : ''), onClick: props.onAbrir },
        h(Ico, { name: 'plus', size: 12 }), props.texto),
      props.extra || null),
    props.abierto ? props.formulario : null);
}

// «Las vendi…» de un faltante: venta manual que sale de los lotes de ESTE keko.
function FormVenta(props) {
  var f = props.fila;
  var falta = -f.diferencia;
  var sC = useState(String(falta)); var cant = sC[0]; var setCant = sC[1];
  var sP = useState(''); var precio = sP[0]; var setPrecio = sP[1];
  var sM = useState('creditos'); var moneda = sM[0]; var setMoneda = sM[1];
  var sMer = useState(false); var mercadillo = sMer[0]; var setMercadillo = sMer[1];
  var lotes = f.lotes_ltd_faltantes || [];
  function guardar() {
    var c = leerNumero(cant); var p = leerNumero(precio);
    if (!c || c < 1 || c > falta) { props.onError('La cantidad debe estar entre 1 y ' + falta + '.'); return; }
    if (p === null || isNaN(p) || p < 0) { props.onError('Escribe el precio de venta por unidad.'); return; }
    props.onEnviar('/api/furnis/' + f.furni_id + '/vender-en-mano', {
      cantidad: c, precio: p, moneda: mercadillo ? 'creditos' : moneda, mercadillo: mercadillo, keko: props.keko,
      lote_id: lotes.length === 1 && c === 1 ? lotes[0].lote_id : null,
    }, props.nombre + ': venta de ' + unidades(c) + ' registrada');
  }
  return h(Formulario, { onCancelar: props.onCerrar, onGuardar: guardar, enviando: props.enviando, textoGuardar: 'Registrar venta' },
    h(Campo, { l: 'Cantidad' }, h('input', { className: 'inp inp-num', style: { width: 80 }, value: cant, inputMode: 'numeric', onChange: function (e) { setCant(e.target.value); } })),
    h(Campo, { l: 'Venta c/u' }, h('input', { className: 'inp inp-num', style: { width: 110 }, value: precio, autoFocus: true, inputMode: 'decimal', onChange: function (e) { setPrecio(e.target.value); } })),
    mercadillo ? null : h(Campo, { l: 'Moneda' }, h(SelectorMoneda, { valor: moneda, onChange: setMoneda })),
    h('label', { className: 'check', style: { alignSelf: 'center' } },
      h('input', { type: 'checkbox', checked: mercadillo, onChange: function (e) { setMercadillo(e.target.checked); } }),
      h('span', null, mercadillo ? 'En el mercadillo: pon lo que pagó el comprador (se guarda el neto)' : 'En el mercadillo (se guarda el neto)')));
}

// «Vinieron de otro keko…»: trae a este keko unidades que la app tiene en otro. Tu eliges
// de cual: para la mayoria (un keko manual nunca envia su inventario) la app no tiene
// ninguna prueba de que se movieran, asi que no lo da por hecho (v1.5.2).
function FormTraer(props) {
  var f = props.fila;
  var opciones = f.otros || [];
  var sO = useState(opciones.length === 1 ? opciones[0].keko : ''); var origen = sO[0]; var setOrigen = sO[1];
  var elegido = opciones.find(function (o) { return o.keko === origen; }) || null;
  function tope(o) { return Math.min(f.diferencia, o ? o.unidades : f.diferencia); }
  var sC = useState(String(tope(elegido))); var cant = sC[0]; var setCant = sC[1];
  function elegir(keko) {
    setOrigen(keko);
    setCant(String(tope(opciones.find(function (o) { return o.keko === keko; }) || null)));
  }
  function guardar() {
    if (!elegido) { props.onError('Elige de qué keko vinieron.'); return; }
    var c = leerNumero(cant);
    var maximo = tope(elegido);
    if (!c || c < 1 || c > maximo) { props.onError('La cantidad debe estar entre 1 y ' + maximo + '.'); return; }
    props.onEnviar('/api/auditoria/mover', { furni_id: f.furni_id, cantidad: c, desde: elegido.keko, hacia: props.keko },
      props.nombre + ': ' + unidades(c) + pl(c, ' vino de ', ' vinieron de ') + elegido.keko);
  }
  return h(Formulario, { onCancelar: props.onCerrar, onGuardar: guardar, enviando: props.enviando, textoGuardar: 'Traer a ' + props.keko },
    h(Campo, { l: '¿De qué keko vinieron?' },
      h('select', { className: 'inp', value: origen, autoFocus: true, onChange: function (e) { elegir(e.target.value); } },
        opciones.length > 1 ? h('option', { value: '' }, 'Elige un keko…') : null,
        opciones.map(function (o) {
          return h('option', { key: o.keko, value: o.keko }, o.keko + ' · ' + unidades(o.unidades) + ' en la app' + (o.auditado === false ? ' (keko manual)' : ''));
        }))),
    h(Campo, { l: 'Cantidad' }, h('input', { className: 'inp inp-num', style: { width: 80 }, value: cant, inputMode: 'numeric', onChange: function (e) { setCant(e.target.value); } })));
}

// «Estan en otro keko»: mueve unidades de este keko (faltantes) o sin keko asignado a otro.
function FormMover(props) {
  var f = props.fila;
  var maximo = props.maximo;
  var sC = useState(String(maximo)); var cant = sC[0]; var setCant = sC[1];
  var sK = useState(''); var destino = sK[0]; var setDestino = sK[1];
  var lotes = props.desde ? (f.lotes_ltd_faltantes || []) : [];
  function guardar() {
    var c = leerNumero(cant);
    if (!c || c < 1 || c > maximo) { props.onError('La cantidad debe estar entre 1 y ' + maximo + '.'); return; }
    if (!destino.trim() || destino.trim() === props.keko) { props.onError('Escribe el keko donde están (distinto de ' + props.keko + ').'); return; }
    props.onEnviar('/api/auditoria/mover', {
      furni_id: f.furni_id, cantidad: c, desde: props.desde, hacia: destino.trim(),
      lote_ids: lotes.length ? lotes.map(function (l) { return l.lote_id; }) : null,
    }, props.nombre + ': ' + unidades(c) + pl(c, ' pasa a ', ' pasan a ') + destino.trim());
  }
  return h(Formulario, { onCancelar: props.onCerrar, onGuardar: guardar, enviando: props.enviando, textoGuardar: 'Mover' },
    h(Campo, { l: 'Cantidad' }, h('input', { className: 'inp inp-num', style: { width: 80 }, value: cant, inputMode: 'numeric', onChange: function (e) { setCant(e.target.value); } })),
    h(Campo, { l: '¿En qué keko están?' }, h('input', { className: 'inp', style: { width: 180 }, value: destino, autoFocus: true, list: 'kekos-conocidos', placeholder: 'Nombre del keko', onChange: function (e) { setDestino(e.target.value); } })));
}

export function AuditoriaView(props) {
  var sA = useState(null); var aud = sA[0]; var setAud = sA[1];
  var sAb = useState(null); var abierto = sAb[0]; var setAbierto = sAb[1];
  var sNR = useState(false); var verNoReg = sNR[0]; var setVerNoReg = sNR[1];
  var sEx = useState(false); var verExcl = sEx[0]; var setVerExcl = sEx[1];
  var sOf = useState(false); var verOfertas = sOf[0]; var setVerOfertas = sOf[1];
  var sConf = useState(null); var confirmacion = sConf[0]; var setConfirmacion = sConf[1];
  var sEnv = useState(false); var enviando = sEnv[0]; var setEnviando = sEnv[1];
  var sCmp = useState(false); var comparando = sCmp[0]; var setComparando = sCmp[1];
  // La primera carga fallo (v1.6.1): se dice y se ofrece reintentar, no un spinner eterno.
  var sFa = useState(false); var fallo = sFa[0]; var setFallo = sFa[1];
  // La tarjeta recien resuelta se despide antes de que la lista se vuelva a pedir.
  var sSale = useState(null); var saliendo = sSale[0]; var setSaliendo = sSale[1];

  function cargar(keko) {
    setFallo(false);
    return API.get('/api/auditoria' + (keko ? '?keko=' + encodeURIComponent(keko) : '')).then(function (r) { if (r) setAud(r); else setFallo(true); return r; });
  }
  // Al entrar, el primer keko (o el de la notificacion en la que hiciste clic).
  useEffect(function () {
    setAbierto(null);
    cargar(props.abrir ? props.abrir.keko : null);
  }, [props.abrir]);
  // Llego una foto nueva del Sniper (auditoria en vivo): se compara de nuevo, en silencio.
  useEffect(function () {
    if (props.senal && aud) cargar(aud.keko);
  }, [props.senal]);

  // «Comparar de nuevo»: vuelve a pedir la comparacion a la base (contra la ultima foto
  // del Sniper) y recarga los datos de la app (nombres, lotes y el numero del menu). El
  // boton gira mientras trabaja (al menos un instante, para que se note) y al terminar
  // un aviso dice como quedo.
  function compararDeNuevo() {
    if (comparando) return;
    setComparando(true);
    setAbierto(null);
    var pausa = new Promise(function (listo) { setTimeout(listo, 450); });
    Promise.all([cargar(aud.keko), props.onRecargar ? props.onRecargar() : null, pausa]).then(function (x) {
      setComparando(false);
      var r = x[0];
      if (!r) return;
      if (!r.keko) { props.onAviso('Todavía no llega ningún inventario del Sniper'); return; }
      var n = r.pendientes;
      props.onAviso('Auditoría de ' + r.keko + ' al día: ' + (n ? n + pl(n, ' furni con diferencias', ' furnis con diferencias') : 'todo cuadra') +
        ' · inventario enviado ' + fmtHace(r.recibido_en) + (r.mercadillo ? ', Mercadillo leído ' + fmtHace(r.mercadillo.leida_en) : ''));
    });
  }
  function botonComparar() {
    return h('button', { className: 'btn' + (comparando ? ' girando' : ''), onClick: compararDeNuevo, disabled: enviando || comparando, 'aria-busy': comparando ? 'true' : null },
      h(Ico, { name: 'refresh', size: 14 }), comparando ? 'Comparando…' : 'Comparar de nuevo');
  }

  // msg: texto, o una funcion de la respuesta. sale: la clave de la tarjeta que queda resuelta.
  function enviar(url, cuerpo, msg, metodo, sale) {
    _submitGuard(enviando, setEnviando, function () {
      return (metodo === 'put' ? API.put(url, cuerpo) : API.post(url, cuerpo)).then(function (r) {
        // Lo del Mercadillo se niega si ya cambio (409): se vuelve a pedir para ver como quedo.
        if (!r) return url.indexOf('/mercadillo/') !== -1 ? cargar(aud.keko) : null;
        setAbierto(null);
        props.onCambio(typeof msg === 'function' ? msg(r) : msg);
        if (sale) setSaliendo(sale);
        return new Promise(function (listo) { setTimeout(listo, sale ? 260 : 0); })
          .then(function () { return cargar(aud.keko); }).then(function (x) { setSaliendo(null); return x; });
      });
    });
  }

  if (!aud && fallo) {
    return h('div', { className: 'contenedor fade-in' }, h('div', { className: 'card panel-error' },
      h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', fontWeight: 700, fontSize: 15 } },
        h(Ico, { name: 'alert', size: 18, color: 'var(--red)' }), 'No se pudo cargar la auditoría'),
      h('p', { className: 'suave', style: { fontSize: 13, margin: '8px 0 12px', lineHeight: 1.55 } }, 'Mira el detalle del error, cópialo para enviarlo y prueba de nuevo.'),
      h('div', { style: { display: 'flex', gap: 8 } },
        props.onVerErrores ? h('button', { className: 'btn', onClick: props.onVerErrores }, h(Ico, { name: 'copy', size: 14 }), 'Ver y copiar detalles') : null,
        h('button', { className: 'btn btn-verde', onClick: function () { cargar(props.abrir ? props.abrir.keko : null); } }, h(Ico, { name: 'refresh', size: 14 }), 'Reintentar'))));
  }
  if (!aud) return h('div', { className: 'contenedor' }, h('div', { className: 'spinner' }));

  if (!aud.keko) {
    return h('div', { className: 'contenedor fade-in' }, h('div', { className: 'card', style: { maxWidth: 640 } },
      h('div', { className: 'card-titulo' }, h(Ico, { name: 'audit', size: 16 }), 'Auditoría'),
      h('p', { className: 'card-sub', style: { lineHeight: 1.6, marginTop: 8 } },
        'Todavía no llega ningún inventario. Cada sniper envía el inventario de su keko al iniciar sesión en Habbo; aquí verás solo las diferencias con lo que la app tiene en mano: sobrantes, faltantes y furnis sin registrar.'),
      props.demo ? h('div', { className: 'aviso aviso-ambar', style: { marginTop: 10 } }, 'Modo demo: en Ajustes → «Inventario» simulas el envío del inventario de un keko.') : null,
      h('div', { style: { marginTop: 12 } }, botonComparar())));
  }

  var K = aud.keko;
  var filas = aud.filas || [];
  var porFurni = {};
  (props.furnis || []).forEach(function (f) { porFurni[f.id] = f; });
  var conocidos = {};
  (aud.kekos || []).forEach(function (k) { conocidos[k.keko] = true; });
  (props.compras || []).forEach(function (c) { if (c.keko) conocidos[c.keko] = true; });
  filas.forEach(function (f) { (f.otros || []).forEach(function (o) { conocidos[o.keko] = true; }); });

  var sobrantes = filas.filter(function (f) { return f.categoria === 'sobrante'; });
  var faltantes = filas.filter(function (f) { return f.categoria === 'faltante'; });
  var ltds = filas.filter(function (f) { return f.categoria === 'ltd'; });
  var noReg = filas.filter(function (f) { return f.categoria === 'no_registrado'; });
  var sinKeko = filas.filter(function (f) { return f.categoria === 'sin_keko'; });
  var asignables = sobrantes.filter(function (f) { return f.sin_asignar > 0; });
  var mercado = aud.mercado || [];
  var conMerc = !!aud.mercadillo;
  var r = aud.resumen || {};

  function furniDe(f) {
    var base = f.furni_id && porFurni[f.furni_id];
    if (base) return base;
    if (f.catalogo) return f.catalogo;
    return { nombre: f.nombre || ('Sprite ' + f.sprite_id + ' (' + f.tipo + ')') };
  }
  function nombreDe(f) { return furniDe(f).nombre; }

  function asignarTodo() {
    _submitGuard(enviando, setEnviando, function () {
      var cadena = Promise.resolve(0);
      asignables.forEach(function (f) {
        cadena = cadena.then(function (n) {
          return API.post('/api/auditoria/mover', { furni_id: f.furni_id, cantidad: Math.min(f.diferencia, f.sin_asignar), desde: null, hacia: K })
            .then(function (x) { return x ? n + 1 : n; });
        });
      });
      return cadena.then(function (n) { props.onCambio(n + ' furni(s) con unidades sin keko asignadas a ' + K); return cargar(K); });
    });
  }

  function quitarNoRegistrados() {
    enviar('/api/auditoria/excluir', { keko: K, items: noReg.map(function (f) { return { sprite_id: f.sprite_id, tipo: f.tipo, unidades: f.diferencia, habbo: f.habbo, app: f.app }; }) },
      noReg.length + pl(noReg.length, ' furni quitado', ' furnis quitados') + ' de la auditoría de ' + K);
  }

  function excluir(f, unidadesExcl) {
    enviar('/api/auditoria/excluir', { keko: K, sprite_id: f.sprite_id, tipo: f.tipo, unidades: unidadesExcl, habbo: f.habbo, app: f.app },
      unidadesExcl ? nombreDe(f) + ': ' + unidades(unidadesExcl) + ' fuera de la auditoría' : nombreDe(f) + ' vuelve a la auditoría');
  }

  // Las unidades en la mano sin keko asignado de un furni: pueden ser las que estan a la venta.
  function sinKekoEnMano(furniId) {
    return furniId ? (props.compras || []).reduce(function (s, c) { return s + (c.furni_id === furniId && !c.keko && c.estado === 'comprado' ? c.cantidad : 0); }, 0) : 0;
  }
  // Lo que necesita cada caja del Mercadillo de una tarjeta (componentes/AuditoriaMercadillo.js).
  function paraCaja(f, k, dentro, abiertoAqui, abrir) {
    var nombre = nombreDe(f);
    var firmes = (dentro ? f.mercado.cajas : f.cajas).filter(function (c) { return !c.aclarando; });
    var ref = function (c) { return { keko: K, sprite_id: c.sprite_id, tipo: c.tipo, numero_ltd: c.numero_ltd }; };
    return {
      K: K, nombre: nombre, dentro: dentro, sale: firmes.length === 1 && (!dentro || f.categoria !== 'ltd'), ref: ref, enviando: enviando, onError: props.onError,
      abierto: abiertoAqui, abrir: abrir, cerrar: function () { setAbierto(null); }, confirmar: setConfirmacion,
      app: dentro ? { mano: f.app, venta: f.mercado.venta.app } : (f.app || { mano: 0, venta: 0 }),
      falta: dentro && f.categoria === 'faltante' ? -f.diferencia : 0, sobra: dentro ? f.diferencia : 0, sinKekoEnMano: sinKekoEnMano(f.furni_id),
      enLote: function (id) { var l = (props.compras || []).find(function (c) { return c.id === id; }); return l ? l.cantidad : 0; },
      enviar: function (url, cuerpo, msg, op) { enviar(url, cuerpo, msg, null, op && op.sale ? k : null); },
      resolver: function (c, accion, datos, msg, entera) {
        enviar('/api/auditoria/mercadillo/resolver', Object.assign(ref(c), { accion: accion }, datos), msg, null, entera && firmes.length === 1 ? k : null);
      },
    };
  }
  function cajasDe(cajas, x) {
    return cajas.map(function (c, i) {
      return c.aclarando ? h(LineaAclarando, { key: 'a' + i, caja: c }) : h(CajaMercadillo, { key: c.caso + (c.numero_ltd || ''), caja: c, x: x });
    });
  }
  // Un furni que solo difiere en el Mercadillo.
  function FilaMercado(f) {
    var k = 'mk:' + f.tipo + ':' + f.sprite_id;
    var abiertoAqui = abierto && abierto.clave === k ? abierto.accion : null;
    var x = paraCaja(f, k, false, abiertoAqui, function (accion) { setAbierto(abiertoAqui === accion ? null : { clave: k, accion: accion }); });
    var numeros = [];
    f.cajas.forEach(function (c) { if (c.numero_ltd) numeros.push(c.numero_ltd); });
    var igual = f.habbo && f.habbo.venta === f.app.venta;
    return h('div', { key: k, className: 'aud-fila' + (saliendo === k ? ' sale' : '') },
      h('div', { className: 'aud-top' },
        h('div', { style: { flex: 1, minWidth: 200 } }, h(NombreFurni, { furni: furniDe(f), ltds: numeros,
          sub: f.furni_id ? null : (f.tipo ? 'No está en la app · sprite ' + f.sprite_id + (f.tipo === 'pared' ? ' (pared)' : '') : 'LTD de suelo o de pared · sprite ' + f.sprite_id) })),
        f.habbo ? h(Cuentas, {
          mano: f.habbo.mano || f.app.mano || !igual ? { habbo: f.habbo.mano, app: f.app.mano } : null, otraMano: f.habbo.mano !== f.app.mano ? 'fuera de la auditoría' : null,
          venta: { habbo: f.habbo.venta, app: f.app.venta }, otraVenta: igual ? otroDato(f.cajas) : null }) : null),
      cajasDe(f.cajas, x));
  }

  function formDe(f, accion) {
    var comunes = { key: accion, fila: f, keko: K, nombre: nombreDe(f), enviando: enviando, onError: props.onError, onEnviar: enviar, onCerrar: function () { setAbierto(null); } };
    // 'entrada' (sin costos del Sniper), 'entrada-<n>' (el tramo n) o 'entrada-sin' (lo
    // que sobra sin costo conocido).
    if (accion.indexOf('entrada') === 0) {
      var tramos = tramosDelSniper(f);
      var cual = accion.slice(8);
      var tramo = cual && cual !== 'sin' ? tramos[Number(cual)] || null : null;
      var sinCosto = porRegistrar(f) - tramos.reduce(function (s, t) { return s + t.unidades; }, 0);
      return h(FormEntrada, Object.assign(comunes, { tramo: tramo, cantidad: tramo ? tramo.unidades : cual === 'sin' ? sinCosto : f.diferencia }));
    }
    if (accion === 'venta') return h(FormVenta, comunes);
    if (accion === 'traer') return h(FormTraer, comunes);
    if (accion === 'mover') return h(FormMover, Object.assign(comunes, { maximo: -f.diferencia, desde: K }));
    if (accion === 'mover-sin') return h(FormMover, Object.assign(comunes, { maximo: f.sin_asignar, desde: null }));
    return null;
  }

  // «Puede ser lo que tenias publicado»: lo publicado de este furni en este keko o sin keko
  // que pudo volver a la mano sin que el Sniper lo viera. `n`: hasta lo que sobra en la foto.
  function regreso(f) {
    var p = f.publicadas || {};
    var lotes = ordenDevolver(p.lotes);
    var posibles = lotes.reduce(function (s, l) { return s + l.cantidad; }, 0);
    var n = Math.min(f.diferencia, posibles);
    return { lotes: lotes, posibles: posibles, n: n, otros: (p.unidades || 0) - (p.devolvibles || 0) };
  }
  function lineaRegreso(l) {
    var r = restante({ estado: 'publicado', publicado_en: l.publicado_en }, Date.now());
    return h('div', { key: l.lote_id, className: 'aud-regreso-lote' },
      h('span', { className: 'mono' }, 'Nº ' + l.lote_id), l.numero_ltd ? h(EtiquetaLtd, { numero: l.numero_ltd }) : null,
      h('b', { className: 'mono' }, l.cantidad + ' und'),
      h('span', null, (l.keko ? 'en ' + l.keko : 'sin keko') + ' · publicada ' + fmtHace(l.publicado_en) + ' ' + (l.publicado_por === 'manual' ? 'por ti' : 'por el Sniper')
        + (l.precio_lista !== null && l.precio_lista !== undefined ? ' a ' + fmtLg(l.precio_lista) + (l.moneda_lista === 'lingos' ? ' L' : ' c') : '')),
      l.caducada ? h(EtiquetaCaducada, {})
        : h('span', { className: 'tag tag-morado' }, h(Ico, { name: 'lock', size: 11, sw: 2.2 }), 'Vigente · caduca en ' + textoTiempo(r)));
  }
  function confirmarRegreso(f) {
    var x = regreso(f);
    var resta = x.n;
    var tomas = [];
    x.lotes.forEach(function (l) { if (resta > 0) { var t = Math.min(l.cantidad, resta); tomas.push({ l: l, t: t }); resta -= t; } });
    setConfirmacion({ titulo: 'Volvió del Mercadillo', icono: 'undo', textoBoton: 'Volvió del Mercadillo',
      mensaje: h('span', null, h('b', null, unidades(x.n)), ' de «' + nombreDe(f) + '» ' + pl(x.n, 'vuelve', 'vuelven') + ' de Publicado a Comprado en ' + K + ': ',
        tomas.map(function (t) { return 'lote Nº ' + t.l.lote_id + (t.l.keko ? '' : ' (sin keko, pasa a ' + K + ')') + ' · ' + unidades(t.t) + ', publicada ' + fmtHace(t.l.publicado_en) + (t.l.caducada ? ' (caducada)' : ''); }).join('; ') + '.',
        h('span', { className: 'suave', style: { display: 'block', marginTop: 8, fontSize: 12 } },
          'Hazlo solo si lo quitaste del Mercadillo en Habbo (o caducó). Si fue otra unidad igual (un tradeo, un regalo), usa «Registrar entrada».')),
      accion: function () {
        enviar('/api/auditoria/regreso', { keko: K, furni_id: f.furni_id, cantidad: x.n },
          nombreDe(f) + ': ' + unidades(x.n) + pl(x.n, ' volvió', ' volvieron') + ' del Mercadillo a Comprado en ' + K);
      } });
  }
  function BloqueRegreso(f) {
    var x = regreso(f);
    if (!x.n) return null;
    // Con la lectura del Mercadillo ya se sabe si lo publicado en este keko sigue a la venta: solo
    // queda la duda con lo publicado sin keko, o con lo que publicaste despues de leerlo.
    if (f.mercado && !f.mercado.nuevas && x.lotes.some(function (l) { return l.keko; })) return null;
    var sinKeko = x.lotes.some(function (l) { return !l.keko; });
    return h('div', { key: 'regreso', className: 'aud-regreso' },
      h('div', { className: 'aud-regreso-t' }, h(Ico, { name: 'store', size: 14 }), 'Puede ser lo que tenías publicado'),
      h('div', { className: 'aud-regreso-txt' }, 'Tienes ' + x.posibles + ' und de este furni en el Mercadillo. Si ' + pl(x.posibles, 'la quitaste', 'las quitaste')
        + ' en Habbo, o ' + pl(x.posibles, 'caducó', 'caducaron') + ', y el Sniper no lo vio, ' + pl(x.n, 'devuélvela', 'devuélvelas') + ' a Comprado: la foto trae '
        + f.diferencia + ' de más.' + (sinKeko ? ' Lo publicado sin keko pasa a ' + K + '.' : '')
        + (x.otros > 0 ? ' (' + unidades(x.otros) + ' con otro número LTD no ' + pl(x.otros, 'cuenta', 'cuentan') + ': la foto no trae ese número.)' : '')),
      x.lotes.map(lineaRegreso),
      h('div', { className: 'aud-regreso-pie' },
        h('button', { className: 'btn btn-chico btn-verde', onClick: function () { confirmarRegreso(f); }, disabled: enviando },
          h(Ico, { name: 'undo', size: 12 }), 'Volvió del Mercadillo' + (x.n > 1 ? ' (' + x.n + ')' : ''))));
  }

  function Fila(f) {
    var k = clave(f);
    var abiertoAqui = abierto && abierto.clave === k ? abierto.accion : null;
    var abrir = function (accion) { setAbierto(abiertoAqui === accion ? null : { clave: k, accion: accion }); };
    var mk = f.mercado || null;
    // Un faltante, sin las unidades que ya se sabe que estan a la venta.
    var queda = f.categoria === 'faltante' ? sinExplicar(f) : f;
    var falta = -queda.diferencia;
    var acciones = [];
    var notas = [];
    var lineas = null;
    var quitarCabecera = null;
    if (f.exclusion_vencida) notas.push('Antes lo quitaste de la auditoría, pero su cantidad cambió: decide de nuevo.');
    if (f.categoria === 'sobrante' || f.categoria === 'no_registrado') {
      var textoEntrada = f.categoria === 'no_registrado' ? 'Agregar al inventario' : 'Registrar entrada';
      // Con costos del Sniper, una linea por tramo (cada una con su entrada a su costo
      // exacto) y otra para lo que sobra sin costo; sin costos, el boton de siempre.
      var tramos = tramosDelSniper(f);
      var sinCosto = tramos.length ? porRegistrar(f) - tramos.reduce(function (s, t) { return s + t.unidades; }, 0) : 0;
      var nLineas = tramos.length ? tramos.length + (sinCosto > 0 ? 1 : 0) : 0;
      // «Quitar de la auditoria» afecta a TODO el furni, asi que va donde se lee asi:
      //   sin lineas de costo  -> en la fila de acciones, a la derecha (una sola fila);
      //   una sola linea       -> en esa misma linea, junto a su «+» (sin fila extra);
      //   varias lineas        -> en la cabecera del furni, junto al +N: al pie de la
      //                           ultima linea pareceria que quita solo ese tramo.
      var botonQuitar = function (clase) {
        return h('button', { key: 'x', className: 'btn btn-chico btn-quitar' + (clase ? ' ' + clase : ''),
          title: 'Quita el furni entero de la auditoría: no es mercancía (decoración, regalos…). Si llega o compras otra unidad, vuelve a aparecer.',
          onClick: function () { excluir(f, f.diferencia); } },
          h(Ico, { name: 'minus', size: 12 }), 'Quitar de la auditoría');
      };
      if (nLineas > 1) quitarCabecera = botonQuitar('en-cabecera');
      if (tramos.length) {
        var linea = function (accion, tramo, n) {
          return h(LineaTramo, { key: accion, tramo: tramo, unidades: n, texto: textoEntrada, abierto: abiertoAqui === accion,
            onAbrir: function () { abrir(accion); }, formulario: abiertoAqui === accion ? formDe(f, accion) : null,
            extra: nLineas === 1 ? botonQuitar() : null });
        };
        lineas = h('div', { className: 'aud-tramos' },
          h('div', { className: 'aud-tramos-t' }, h(Ico, { name: 'bolt', size: 12, color: 'var(--green)' }),
            tramos.length > 1 ? 'Costos según el Sniper: un tramo por cada precio de compra' : 'Costo según el Sniper'),
          tramos.map(function (t, i) { return linea('entrada-' + i, t, t.unidades); }),
          sinCosto > 0 ? linea('entrada-sin', null, sinCosto) : null);
      }
      if (f.sin_asignar > 0) {
        var n = Math.min(f.diferencia, f.sin_asignar);
        acciones.push(h('button', { key: 's', className: 'btn btn-chico btn-verde', title: 'Lotes de la app sin keko (Excel, compras manuales o del Sniper antes de la auditoría)', onClick: function () {
          enviar('/api/auditoria/mover', { furni_id: f.furni_id, cantidad: n, desde: null, hacia: K }, nombreDe(f) + ': ' + unidades(n) + pl(n, ' asignada a ', ' asignadas a ') + K);
        } }, 'Son de este keko (' + f.sin_asignar + ' sin asignar)'));
      }
      // Otros kekos con unidades de este furni en la app. Solo se SUGIEREN como origen con
      // evidencia: ese keko tiene Sniper y su propia foto dice que alli faltan (sobran aqui y
      // faltan alla: se movieron). Un keko manual nunca envia su inventario, asi que no hay
      // prueba: se elige a mano en «Vinieron de otro keko…». Sin la migracion 20261013000000
      // no llega la evidencia y todo va al formulario.
      var otros = f.otros || [];
      var conEvidencia = otros.filter(function (o) { return o.auditado && o.faltan > 0; });
      conEvidencia.forEach(function (o) {
        var m = Math.min(f.diferencia, o.faltan);
        acciones.push(h('button', { key: 'o' + o.keko, className: 'btn btn-chico',
          title: 'En la foto de ' + o.keko + ' faltan ' + unidades(o.faltan) + ' de este furni: lo más probable es que las pasaras de allá a este keko.',
          onClick: function () {
            enviar('/api/auditoria/mover', { furni_id: f.furni_id, cantidad: m, desde: o.keko, hacia: K }, nombreDe(f) + ': ' + unidades(m) + pl(m, ' vino de ', ' vinieron de ') + o.keko);
          } }, 'Vinieron de ' + o.keko + ' (allá faltan ' + o.faltan + ')'));
      });
      if (otros.length > conEvidencia.length) {
        acciones.push(h('button', { key: 'ot', className: 'btn btn-chico' + (abiertoAqui === 'traer' ? ' activo' : ''), onClick: function () { abrir('traer'); } },
          'Vinieron de otro keko…'));
      }
      if (!lineas) {
        acciones.push(h('button', { key: 'e', className: 'btn btn-chico' + (abiertoAqui === 'entrada' ? ' activo' : ''), onClick: function () { abrir('entrada'); } },
          h(Ico, { name: 'plus', size: 12 }), textoEntrada));
      }
      if (!nLineas) acciones.push(botonQuitar('a-la-derecha'));
    } else if (f.categoria === 'faltante' && falta > 0) {
      acciones.push(h('button', { key: 'v', className: 'btn btn-chico' + (abiertoAqui === 'venta' ? ' activo' : ''), onClick: function () { abrir('venta'); } }, falta === 1 ? 'La vendí…' : 'Las vendí…'));
      acciones.push(h('button', { key: 'm', className: 'btn btn-chico' + (abiertoAqui === 'mover' ? ' activo' : ''), onClick: function () { abrir('mover'); } }, falta === 1 ? 'Está en otro keko' : 'Están en otro keko'));
      acciones.push(h('button', { key: 'b', className: 'btn btn-chico btn-peligro', onClick: function () {
        var lotes = (queda.lotes_ltd_faltantes || []).map(function (l) { return l.lote_id; });
        setConfirmacion({ titulo: 'Borrar unidades', peligro: true, icono: 'trash', textoBoton: 'Borrar',
          mensaje: h('span', null, 'Se eliminan ', h('b', null, unidades(falta)), ' de «' + nombreDe(f) + '» del keko ' + K + ', sin registrar venta ni pérdida.'),
          accion: function () { enviar('/api/auditoria/baja', { furni_id: f.furni_id, cantidad: falta, keko: K, lote_ids: lotes.length ? lotes : null }, nombreDe(f) + ': ' + unidades(falta) + pl(falta, ' borrada', ' borradas')); } });
      } }, 'Borrar'));
    } else if (f.categoria === 'sin_keko') {
      acciones.push(h('button', { key: 'm', className: 'btn btn-chico' + (abiertoAqui === 'mover-sin' ? ' activo' : ''), onClick: function () { abrir('mover-sin'); } }, 'Están en otro keko'));
      acciones.push(h('button', { key: 'b', className: 'btn btn-chico btn-peligro', onClick: function () {
        setConfirmacion({ titulo: 'Borrar unidades', peligro: true, icono: 'trash', textoBoton: 'Borrar',
          mensaje: h('span', null, 'Se eliminan ', h('b', null, unidades(f.sin_asignar)), ' sin keko de «' + nombreDe(f) + '», sin registrar venta ni pérdida.'),
          accion: function () { enviar('/api/auditoria/baja', { furni_id: f.furni_id, cantidad: f.sin_asignar, keko: null }, nombreDe(f) + ': ' + unidades(f.sin_asignar) + ' sin keko ' + pl(f.sin_asignar, 'borrada', 'borradas')); } });
      } }, 'Borrar'));
      notas.push('Si las vendiste, regístralo en Inventario → Venta.');
    } else if (f.categoria === 'ltd') {
      var faltantesL = f.lotes_ltd_faltantes || [];
      if (faltantesL.length === 1 && (f.ltds_nuevos || []).length === 1) {
        var nuevo = f.ltds_nuevos[0];
        acciones.push(h('button', { key: 'c', className: 'btn btn-chico btn-verde', onClick: function () {
          enviar('/api/compras/' + faltantesL[0].lote_id + '/ltd', { numero_ltd: nuevo }, nombreDe(f) + ': el número pasa a #' + nuevo, 'put');
        } }, 'Corregir: es #' + nuevo));
      } else {
        notas.push('Revisa los números en el detalle de cada lote (Inventario → Número LTD).');
      }
    }

    var dif = f.categoria === 'ltd' || f.categoria === 'sin_keko' ? null : f.diferencia;
    var x = mk ? paraCaja(f, k, true, abiertoAqui, abrir) : null;
    var enVenta = mk ? mk.venta.habbo + mk.venta.app > 0 : false;
    return h('div', { key: k, className: 'aud-fila' + (saliendo === k ? ' sale' : '') },
      h('div', { className: 'aud-top' },
        h('div', { style: { flex: 1, minWidth: 200 } }, h(NombreFurni, { furni: furniDe(f),
          ltds: f.categoria === 'faltante' ? (f.ltds_faltantes || []) : (f.ltds_nuevos || []),
          sub: f.furni_id ? null : 'No está en la app · sprite ' + f.sprite_id + (f.tipo === 'pared' ? ' (pared)' : '') })),
        mk ? h(Cuentas, { mano: { habbo: f.habbo, app: f.app }, otraMano: f.categoria === 'ltd' ? 'otro número' : f.excluidas ? (dif > 0 ? '+' : '−') + Math.abs(dif) + ' (' + f.excluidas + ' excluidas)' : null,
          venta: enVenta ? mk.venta : null, otraVenta: mk.venta.habbo === mk.venta.app ? otroDato(mk.cajas) : null })
          : [h('span', { key: 'c', className: 'aud-cant' }, 'Habbo ', h('b', null, f.habbo), ' · App ', h('b', null, f.app),
            f.excluidas ? h('span', { className: 'tenue' }, ' · ' + f.excluidas + ' excluidas') : null,
            f.categoria === 'sin_keko' ? h('span', null, ' · Sin keko ', h('b', null, f.sin_asignar)) : null),
          dif !== null ? h('span', { key: 'd', className: 'aud-dif ' + (dif > 0 ? 'mas' : 'menos') }, (dif > 0 ? '+' : '−') + Math.abs(dif)) : null],
        quitarCabecera),
      f.categoria === 'ltd' ? h('div', { className: 'aud-nota' }, 'En la app: ',
        (f.ltds_faltantes || []).map(function (n) { return h(EtiquetaLtd, { key: 'a' + n, numero: n }); }),
        ' · En Habbo: ', (f.ltds_nuevos || []).map(function (n) { return h(EtiquetaLtd, { key: 'h' + n, numero: n }); })) : null,
      notas.map(function (t, i) { return h('div', { key: i, className: 'aud-nota' }, t); }),
      // Lo publicado que sigue a la venta no es lo que sobra en la mano: se dice, para no dudar.
      mk && f.categoria === 'sobrante' && mk.siguen > 0 ? h('div', { className: 'am-sigue' }, h(Ico, { name: 'store', size: 13 }),
        h('span', null, mk.cajas.some(function (c) { return c.caso === 'volvieron'; })
          ? [pl(mk.siguen, 'La otra que tienes publicada ', 'Las otras ' + mk.siguen + ' que tienes publicadas '), h('b', { key: 's' }, pl(mk.siguen, 'sigue a la venta', 'siguen a la venta')), '.']
          : [pl(mk.siguen, 'La que tienes publicada ', 'Las ' + mk.siguen + ' que tienes publicadas '), h('b', { key: 's' }, pl(mk.siguen, 'sigue a la venta', 'siguen a la venta')), f.diferencia === 1 ? ': esta es otra unidad.' : ': estas son otras unidades.'])) : null,
      mk ? cajasDe(mk.cajas, x) : null,
      mk && f.categoria === 'faltante' && queda !== f && falta > 0 ? h('div', { className: 'am-resto' },
        pl(falta, 'La otra no está', 'Las otras ' + falta + ' no están') + ' ni en la mano ni a la venta. ¿Qué pasó con ' + pl(falta, 'ella', 'ellas') + '?') : null,
      f.categoria === 'sobrante' ? BloqueRegreso(f) : null,
      lineas,
      acciones.length ? h('div', { className: 'aud-acc' }, acciones) : null,
      // La entrada de un tramo se abre bajo su linea; lo demas, al pie de la fila.
      abiertoAqui && abiertoAqui.indexOf('mk-') !== 0 && !(lineas && abiertoAqui.indexOf('entrada') === 0) ? formDe(queda, abiertoAqui) : null);
  }

  function Seccion(titulo, icono, color, lista, extra, dibujar) {
    if (!lista.length) return null;
    return h('div', { key: titulo, style: { display: 'flex', flexDirection: 'column', gap: 8 } },
      h('div', { className: 'aud-sec', style: { color: color } }, h(Ico, { name: icono, size: 15 }), titulo, h('span', { className: 'tenue', style: { fontWeight: 400 } }, '(' + lista.length + ')')),
      extra || null,
      h('div', { className: 'aud-rejilla' }, lista.map(dibujar || Fila)));
  }

  var hayDiferencias = aud.pendientes > 0;

  // Lo que la app corrigio sola en este keko en las ultimas 24 h (decision 2). Hoy, lo que volvio
  // del Mercadillo: su oferta caduco y la foto del Sniper lo trajo en la mano.
  function CorregidoSolo() {
    var v = aud.volvieron || [];
    if (!v.length) return null;
    var ids = [];
    v.forEach(function (x) { (x.lotes || []).forEach(function (id) { if (ids.indexOf(id) === -1) ids.push(id); }); });
    return h('div', { className: 'am-solo' },
      h('div', { className: 'am-solo-t' }, h(Ico, { name: 'check', size: 15, sw: 2.4 }), 'La app corrigió sola en las últimas 24 h',
        props.onVerInventario ? h('button', { className: 'btn btn-chico', onClick: function () { props.onVerInventario({ filtro: 'comprado', keko: K, lotes: ids }); } }, 'Ver en Comprado') : null),
      v.map(function (x, i) {
        var n = Number(x.cantidad) || 0;
        var nombre = typeof x.nombre === 'string' ? x.nombre : 'Un furni';
        return h('div', { key: x.id || i, className: 'am-solo-l' }, h(IconoFurni, { furni: porFurni[x.furni_id] || { nombre: nombre } }),
          h('span', null, h('b', null, nombre), (x.ltds || []).map(function (l) { return ' #' + l; }).join('') + ': ' + n + pl(n, ' volvió', ' volvieron') + ' a Comprado porque caducó su oferta.'),
          h('span', { className: 'cuando' }, fmtHace(x.cuando)));
      }));
  }

  return h('div', { className: 'contenedor fade-in', style: { display: 'flex', flexDirection: 'column', gap: 14 } },
    confirmacion ? h(Confirmar, Object.assign({}, confirmacion, {
      enviando: enviando,
      onClose: function () { setConfirmacion(null); },
      onConfirmar: function () { var a = confirmacion.accion; setConfirmacion(null); a(); } })) : null,
    h('datalist', { id: 'kekos-conocidos' }, Object.keys(conocidos).filter(function (k) { return k !== K; }).map(function (k) { return h('option', { key: k, value: k }); })),

    h('div', { className: 'card' },
      h('div', { style: { display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' } },
        h('div', { style: { flex: 1, minWidth: 240 } },
          h('div', { className: 'card-titulo' }, h(Ico, { name: 'audit', size: 16 }), 'Auditoría'),
          h('div', { className: 'card-sub' }, 'Lo que ', h('b', null, K), ' tiene en Habbo frente a lo que dice la app')),
        botonComparar()),
      (aud.kekos || []).length > 1 ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 12 } },
        aud.kekos.map(function (k) {
          return h('button', { key: k.keko, className: 'chip' + (k.keko === K ? ' activo' : ''), onClick: function () { setAbierto(null); cargar(k.keko); } }, k.keko);
        })) : null,
      h(FotosAuditoria, { aud: aud, chipsMano: [
        h(Chip, { key: 'ok', clase: 'tag-verde' }, (r.coinciden || 0) + pl(r.coinciden || 0, ' coincide', ' coinciden')),
        sobrantes.length ? h(Chip, { key: 's', clase: 'tag-azul' }, sobrantes.length + ' con sobrantes') : null,
        faltantes.length ? h(Chip, { key: 'f', clase: 'tag-rojo' }, faltantes.length + ' con faltantes') : null,
        ltds.length ? h(Chip, { key: 'l', clase: 'tag-ambar' }, ltds.length + ' LTD con otro número') : null,
        sinKeko.length ? h(Chip, { key: 'k', clase: 'tag-ambar' }, sinKeko.length + ' con unidades sin keko') : null,
        noReg.length ? h(Chip, { key: 'n', clase: 'tag-gris' }, noReg.length + ' sin registrar') : null,
        (aud.excluidos || []).length ? h(Chip, { key: 'x', clase: 'tag-gris' }, aud.excluidos.length + pl(aud.excluidos.length, ' excluido', ' excluidos')) : null] }),
      CorregidoSolo()),

    hayDiferencias ? null : h('div', { className: 'aviso', style: { background: 'var(--green-bg)', color: 'var(--green)', fontSize: 13 } },
      'Todo cuadra: lo que la app tiene en mano' + (conMerc ? ' y publicado' : '') + ' en ' + K + ' coincide con Habbo.'),

    h(Aclarandose, { lista: aud.aclarando || [], nombreDe: nombreDe }),

    Seccion('Sobrantes: en la mano hay más en Habbo que en la app', 'mas', 'var(--blue)', sobrantes,
      asignables.length > 1 ? h('div', { className: 'aviso', style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 } },
        h('span', { style: { flex: 1, minWidth: 220 } }, asignables.length + ' furnis tienen unidades sin keko asignado (del Excel, compras manuales o del Sniper antes de la auditoría) que explican su sobrante.'),
        h('button', { className: 'btn btn-chico btn-verde', onClick: asignarTodo, disabled: enviando }, 'Asignarlas a ' + K)) : null),
    Seccion('Faltantes: la app tiene en la mano unidades que no están en Habbo', 'menos', 'var(--red)', faltantes),
    Seccion('LTD con otro número de serie', 'tag', 'var(--gold)', ltds),
    Seccion('En el Mercadillo: lo publicado en la app no es lo que hay a la venta', 'store', 'var(--purple)', mercado, null, FilaMercado),
    Seccion('Sin keko asignado: la app las tiene, pero en este keko no hacen falta', 'alert', 'var(--yellow)', sinKeko),

    noReg.length ? h('div', { className: 'card' },
      h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
        h('button', { className: 'plegable', onClick: function () { setVerNoReg(!verNoReg); } },
          h(Ico, { name: verNoReg ? 'chevdown' : 'chevright', size: 14 }),
          noReg.length + pl(noReg.length, ' furni de tu Habbo no está', ' furnis de tu Habbo no están') + ' en la app (decoración, regalos o un tradeo sin registrar)'),
        h('button', { className: 'btn btn-chico', style: { marginLeft: 'auto' }, onClick: quitarNoRegistrados, disabled: enviando }, 'Quitar todos de la auditoría')),
      verNoReg ? h('div', { className: 'aud-rejilla', style: { marginTop: 10 } }, noReg.map(Fila)) : null) : null,

    (aud.excluidos || []).length ? h('div', { className: 'card' },
      h('button', { className: 'plegable', onClick: function () { setVerExcl(!verExcl); } },
        h(Ico, { name: verExcl ? 'chevdown' : 'chevright', size: 14 }),
        aud.excluidos.length + pl(aud.excluidos.length, ' furni quitado de la auditoría (vuelve', ' furnis quitados de la auditoría (vuelven') + ' a aparecer si cambia su cantidad)'),
      verExcl ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 } }, aud.excluidos.map(function (x) {
        return h('div', { key: clave(x), className: 'aud-top', style: { padding: '4px 0' } },
          h('div', { style: { flex: 1, minWidth: 200 } }, h(NombreFurni, { furni: furniDe(x) })),
          h('span', { className: 'aud-cant' }, unidades(x.unidades) + ' excluidas'),
          h('button', { className: 'btn btn-chico', onClick: function () { excluir(x, 0); }, disabled: enviando }, 'Incluir de nuevo'));
      })) : null) : null,

    conMerc && aud.mercadillo.quitadas.length ? h('div', { className: 'card' },
      h('button', { className: 'plegable', onClick: function () { setVerOfertas(!verOfertas); } },
        h(Ico, { name: verOfertas ? 'chevdown' : 'chevright', size: 14 }),
        aud.mercadillo.quitadas.length + pl(aud.mercadillo.quitadas.length, ' oferta quitada de la auditoría (otra', ' ofertas quitadas de la auditoría (otra') + ' oferta nueva de ese furni volverá a aparecer)'),
      verOfertas ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 } }, aud.mercadillo.quitadas.map(function (q) {
        return h('div', { key: q.offer_id, className: 'aud-top', style: { padding: '4px 0' } },
          h('div', { style: { flex: 1, minWidth: 200 } }, h(NombreFurni, { furni: furniDe(q), ltds: q.numero_ltd ? [q.numero_ltd] : [] })),
          h('span', { className: 'aud-cant' }, 'a la venta a ', h('b', null, fmtLg(q.precio)), ' c'),
          h('button', { className: 'btn btn-chico', disabled: enviando, onClick: function () {
            enviar('/api/auditoria/mercadillo/quitar', { keko: K, ofertas: [q.offer_id], quitar: false }, nombreDe(q) + ': su oferta vuelve a la auditoría');
          } }, 'Incluir de nuevo'));
      })) : null) : null);
}
