// backend/server.js — arma la app Express: conexion con Supabase, catalogo de Habbo.es,
// API local y archivos de la interfaz.
//
// Es una FACTORY async. La usan:
//   - electron/main.js        -> la app de escritorio
//   - scripts/servidor-web.js -> modo navegador (desarrollo) y modo demo
//   - scripts/verificar.js    -> pruebas, con `clienteFijo` (Postgres local PGlite)
//
// Arquitectura: la interfaz (navegador de Electron) habla SOLO con este servidor local
// en 127.0.0.1. Este servidor tiene la sesion de Supabase y hace las consultas. Los
// SniperMercadillo de los VPS no pasan por aca: envian sus eventos (compra, publicar,
// recuperar, venta) directo a Supabase con su token, y Supabase Realtime avisa a este
// servidor, que lo reenvia a la interfaz (y, con las ventas, publica `ventas`: el aviso
// del sistema que muestra Electron si no estas mirando la app).
//
// Registro de errores (v1.6.1, core/registro.js): registro-errores.log en la carpeta de
// datos, con una linea al arrancar, los errores 5xx de este servidor y los que envia la
// interfaz.

const express = require('express');
const path = require('path');
const { EventEmitter } = require('events');
const { crearServicioFurnidata } = require('./services/furnidata');
const { crearServicioConexion } = require('./services/conexion');
const { crearServicioNegocio } = require('./services/negocio');
const { crearServicioInstalacion } = require('./services/instalacion');
const { importarExcel } = require('./services/importarExcel');
const { protegerApiLocal } = require('./core/seguridad');
const { crearDetectorAuditoria, avisoCatalogo, crearAvisosVentas, crearAvisosRegresos } = require('./core/avisos');
const crearRutasApi = require('./routes/api');
const { ClientError, rastro } = require('./core/util');
const { crearRegistroErrores } = require('./core/registro');
const VERSION = require('../package.json').version;

const RAIZ = path.join(__dirname, '..');

async function crearApp({
  dirDatos, raiz = null, log = console.log, iniciarCatalogo = true, cifrado = null,
  clienteFijo = null, demo = null, esperaInventarioMs = undefined,
} = {}) {
  const eventos = new EventEmitter();
  eventos.setMaxListeners(50);
  const registro = crearRegistroErrores({ dirDatos, version: VERSION });
  registro.inicio(demo ? 'modo demo' : '');

  let negocio = null;
  // Catalogo nuevo (se busca solo al abrir la app): tus furnis toman sus nombres, sprites
  // e iconos y, si algo cambio, la interfaz recarga sus datos en silencio. Si trae furnis
  // que antes no estaban, se avisa (`catalogo-nuevo`: notificacion del sistema en Electron).
  const furnidata = crearServicioFurnidata({
    dirDatos,
    log,
    alActualizar: (_api, info) => {
      const aviso = info ? avisoCatalogo(info) : null;
      if (aviso) eventos.emit('evento', { tipo: 'catalogo-nuevo', nuevos: info.nuevos, ...aviso });
      if (negocio) {
        negocio.sincronizarConCatalogo().then((r) => {
          if (r && (r.actualizados || r.vinculados || r.sprites || r.unidos)) eventos.emit('evento', { tipo: 'catalogo', ...r });
        }).catch(() => {});
      }
    },
  });

  // Auditoria en vivo (migracion 20261011000000): al llegar la foto del inventario de un
  // sniper (o la de su Mercadillo, 20261021000000) se compara ese keko y se publica
  // `auditoria` con el resumen (el numero del menu) y los avisos de diferencias NUEVAS
  // (core/avisos.js), que Electron muestra como notificacion del sistema si no estas mirando
  // la app.
  const detector = crearDetectorAuditoria();
  async function baseAuditoria() {
    detector.reiniciar();
    const r = await negocio.revisionAuditoria();
    for (const k of r.kekos) detector.base(k.keko, k.filas, k);
    aclararDespues(r);
  }
  async function revisarAuditoria(kekos) {
    const r = await negocio.revisionAuditoria();
    const avisos = [];
    for (const k of r.kekos) {
      const aviso = kekos.includes(k.keko) ? detector.revisar(k.keko, k.filas, k) : null;
      if (aviso) avisos.push(aviso);
    }
    aclararDespues(r);
    eventos.emit('evento', { tipo: 'auditoria', resumen: negocio.resumirRevision(r), avisos });
  }
  // Lo que se esta aclarando deja de esperarse a los 10 minutos (core/auditoria.js) aunque no
  // llegue otra foto: a esa hora se vuelve a mirar, para contarlo y avisar si sigue ahi.
  let temporizadorAclarar = null;
  function aclararDespues(r) {
    if (temporizadorAclarar) clearTimeout(temporizadorAclarar);
    temporizadorAclarar = null;
    if (!r.hasta) return;
    temporizadorAclarar = setTimeout(() => {
      temporizadorAclarar = null;
      const kekos = r.kekos.filter((k) => k.hasta).map((k) => k.keko);
      revisarAuditoria(kekos).catch((e) => log('No se pudo revisar lo que se estaba aclarando: ' + e.message));
    }, Math.max(1000, r.hasta - Date.now() + 500));
  }
  // Ventas del Sniper (migracion 20261015000000): lo que la base respondio a cada `venta`
  // de la rafaga -> un aviso por keko (core/avisos.js).
  const avisosVentas = crearAvisosVentas();
  async function avisarVentas(filas) {
    const avisos = avisosVentas.avisar(await negocio.detalleVentas(filas.map((f) => f.id)));
    if (avisos.length) eventos.emit('evento', { tipo: 'ventas', avisos });
  }
  // Lo que vuelve del Mercadillo (migracion 20261017000000): de los `recuperar` de la
  // rafaga, los que anoto la base al recibir la foto -> un aviso por keko.
  const avisosRegresos = crearAvisosRegresos();
  async function avisarRegresos(filas) {
    const avisos = avisosRegresos.avisar(await negocio.detalleRegresos(filas.map((f) => f.id)));
    if (avisos.length) eventos.emit('evento', { tipo: 'regresos', avisos });
  }
  const conexion = crearServicioConexion({
    raiz, dirDatos, eventos, log, cifrado,
    clienteFijo: clienteFijo || (demo ? demo.cliente : null),
    demo: !!demo,
    // Los furnis que el Sniper crea solo con sprite_id reciben su nombre oficial antes
    // de que la interfaz los muestre.
    alRecibirEventos: () => negocio.sincronizarConCatalogo(),
    alEscucharInventario: baseAuditoria,
    alRecibirInventario: revisarAuditoria,
    esperaInventarioMs,
    alRecibirVentas: avisarVentas,
    alRecibirRegresos: avisarRegresos,
  });
  negocio = crearServicioNegocio({ conexion, furnidata, alRevisarAuditoria: aclararDespues });

  if (iniciarCatalogo) await furnidata.iniciar();
  else furnidata.cargarCache();
  await conexion.iniciar();
  if (demo) await demo.preparar({ negocio, furnidata });
  if (conexion.estado().estado === 'lista') negocio.sincronizarConCatalogo().catch(() => {});

  const app = express();
  app.disable('x-powered-by');
  app.use(protegerApiLocal());

  // React 18 UMD servido desde node_modules (sin internet ni bundler), heredado de Cartera.
  app.get('/vendor/react.js', (_req, res) => {
    res.sendFile(path.join(path.dirname(require.resolve('react/package.json')), 'umd', 'react.production.min.js'));
  });
  app.get('/vendor/react-dom.js', (_req, res) => {
    res.sendFile(path.join(path.dirname(require.resolve('react-dom/package.json')), 'umd', 'react-dom.production.min.js'));
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(RAIZ, 'public')));

  app.use(crearRutasApi({
    conexion,
    negocio,
    furnidata,
    eventos,
    demo,
    instalacion: crearServicioInstalacion(),
    registro,
    importar: (ruta, opciones) => importarExcel(negocio, furnidata, ruta, opciones),
  }));

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Ruta no encontrada.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof ClientError) {
      // Los errores del usuario (400, 404, 409...) no van al registro; los 5xx y la base
      // sin esquema, si.
      if (err.code >= 500 || err.codigo === 'SIN_ESQUEMA') {
        registro.anotar({ origen: 'servidor', metodo: req.method, ruta: req.originalUrl, status: err.code, codigo: err.codigo, mensaje: err.message });
      }
      return res.status(err.code).json({ error: err.message, codigo: err.codigo || null });
    }
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON invalido.' });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Envio demasiado grande.' });
    log('Error inesperado: ' + (err && err.stack || err));
    registro.anotar({ origen: 'servidor', metodo: req.method, ruta: req.originalUrl, status: 500, mensaje: err && err.message ? err.message : String(err), detalle: rastro(err, 6) });
    // `detalle`: donde fallo, para el informe de errores que la interfaz deja copiar.
    res.status(500).json({ error: err && err.message ? err.message : 'Error interno del servidor.', detalle: rastro(err) });
  });

  async function cerrar() {
    if (temporizadorAclarar) clearTimeout(temporizadorAclarar);
    furnidata.detener();
    await conexion.detener();
    if (demo) await demo.cliente.cerrar();
    else if (clienteFijo && clienteFijo.cerrar) await clienteFijo.cerrar();
  }

  return { app, conexion, negocio, furnidata, eventos, registro, cerrar };
}

module.exports = { crearApp };
