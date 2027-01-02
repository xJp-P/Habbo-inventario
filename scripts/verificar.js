#!/usr/bin/env node
// scripts/verificar.js — pruebas de la logica, la seguridad y la API, SIN nube.
//
//   npm run verificar
//
// Levanta Postgres local (PGlite) con el MISMO esquema de supabase/migrations y corre
// la app completa contra el: dos usuarios (para probar que RLS los aisla), la clave
// anon (lo unico que ve un sniper), el registro de compras del Sniper con token, los
// eventos unificados del Sniper (compra, publicar, recuperar con FIFO), los lotes
// huerfanos, la venta parcial, la comision del mercadillo (la funcion JS de la interfaz
// contra la de la base), la importacion de Excel (con una planilla de prueba que genera
// aqui), el asistente de configuracion, el aviso en tiempo real y las barreras de la API
// local. No toca tu Supabase ni tus datos.

const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { pathToFileURL } = require('url');
const { EventEmitter } = require('events');
const { crearApp } = require('../backend/server');
const { crearClienteLocal } = require('../backend/db/clienteLocal');
const { crearServicioConexion, datosParaSniper } = require('../backend/services/conexion');
const { crearServicioNegocio } = require('../backend/services/negocio');
const { crearServicioFurnidata } = require('../backend/services/furnidata');
const ExcelJS = require('exceljs');
const { leerExcel, importarDatos } = require('../backend/services/importarExcel');
const { crearServicioInstalacion, MIGRACIONES, OPCIONALES } = require('../backend/services/instalacion');
const { validarConfiguracion, leerConfiguracion, fetchConEspera } = require('../backend/db/supabase');
const { crearRegistroErrores } = require('../backend/core/registro');
const { datos: datosSupabase } = require('../backend/db/respuestas');
const { normalizar, rastro, hoyStr } = require('../backend/core/util');
const { DIR_DATOS_DEV } = require('./comun');

let pasos = 0;
function ok(msg) { pasos++; console.log('  ok  ' + msg); }
const cerca = (a, b) => Math.abs(a - b) < 1e-9;
async function rechaza(promesa, patron) {
  await assert.rejects(promesa, (e) => { assert.match(e.message, patron); return true; });
}

// Un «publicar» con la fecha de hace mas de 168 h simula una oferta publicada ENTONCES. Desde la
// migracion 23 la base ignora uno atrasado si despues de caducar su oferta llego una foto de ese
// keko, y las pruebas mandan la foto primero (asi el token aprende su keko). Mientras se envia,
// las fotos pasan a una hora anterior a esa publicacion, como si el evento llegara en su momento,
// y despues recuperan la suya exacta.
async function enSuMomento(pg, eventos, enviar) {
  const fechas = (eventos || []).filter((e) => e && e.tipo_evento === 'publicar' && typeof e.fecha === 'number'
    && e.fecha <= Date.now() - 167 * 3600000).map((e) => e.fecha);
  if (!fechas.length) return enviar();
  const fotos = (await pg.query('select propietario, keko, recibido_en::text as hora from public.inventario_habbo')).rows;
  await pg.query('update public.inventario_habbo set recibido_en = least(recibido_en, $1::timestamptz)',
    [new Date(Math.min(...fechas) - 60000).toISOString()]);
  try {
    return await enviar();
  } finally {
    for (const f of fotos) {
      await pg.query('update public.inventario_habbo set recibido_en = $3::timestamptz where propietario = $1 and keko = $2', [f.propietario, f.keko, f.hora]);
    }
  }
}

// Peticion HTTP cruda (permite forzar Host, Origin y Content-Type para las pruebas).
function pedir(puerto, metodo, ruta, { cuerpo, crudo, tipo, host, origin } = {}) {
  return new Promise((resolve, reject) => {
    const datos = crudo !== undefined ? crudo : cuerpo !== undefined ? JSON.stringify(cuerpo) : null;
    const headers = { Host: host || `127.0.0.1:${puerto}` };
    if (datos !== null) {
      headers['Content-Type'] = tipo || 'application/json';
      headers['Content-Length'] = Buffer.byteLength(datos);
    }
    if (origin) headers.Origin = origin;
    const req = http.request({ host: '127.0.0.1', port: puerto, method: metodo, path: ruta, headers }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(partes);
        let json = null;
        try { json = JSON.parse(buf.toString()); } catch (_) { /* no es JSON */ }
        resolve({ status: res.statusCode, json, bytes: buf.length });
      });
    });
    req.on('error', reject);
    if (datos !== null) req.write(datos);
    req.end();
  });
}

function esperarEvento(puerto, tipo, ms = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: puerto, path: '/api/eventos' }, (res) => {
      let buf = '';
      const t = setTimeout(() => { req.destroy(); reject(new Error('No llego el evento ' + tipo)); }, ms);
      res.on('data', (c) => {
        buf += c;
        const m = new RegExp(`event: ${tipo}\\ndata: (.+)\\n\\n`).exec(buf);
        if (m) { clearTimeout(t); req.destroy(); resolve(JSON.parse(m[1])); }
      });
    });
    req.on('error', () => {});
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'habbo-inventario-'));
  const cache = path.join(DIR_DATOS_DEV, 'furnidata-es.json');
  if (fs.existsSync(cache)) fs.copyFileSync(cache, path.join(dir, 'furnidata-es.json'));

  // ── Empaquetado: lo que la app instalada necesita para actualizarse ──
  // electron-builder quita "build" del package.json que va dentro de la app: leerlo en
  // tiempo de ejecucion rompe el arranque de la app instalada.
  const paquete = require('../package.json');
  const codigoElectron = fs.readdirSync(path.join(__dirname, '..', 'electron')).filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8'));
  assert.ok(codigoElectron.every((c) => !/paquete\.build|package\.json'\)\.build/.test(c)), 'electron/ no lee "build" del package.json');
  const actualizador = fs.readFileSync(path.join(__dirname, '..', 'electron', 'actualizaciones.js'), 'utf8');
  const { owner, repo } = paquete.build.publish;
  assert.ok(actualizador.includes(`{ owner: '${owner}', repo: '${repo}' }`), 'el actualizador apunta al repositorio de build.publish');
  assert.ok(actualizador.includes('`' + paquete.build.mac.artifactName.replace('${ext}', 'zip') + '`'), 'el .zip de Mac tiene el nombre que genera electron-builder');
  ok(`empaquetado: el actualizador apunta a ${owner}/${repo} y al .zip de Mac que genera electron-builder`);

  // ── Workflow de GitHub: publicar el borrador no dispara una segunda compilacion fallida ──
  // Al publicar el borrador, GitHub crea la etiqueta v<version> y el workflow corre otra vez:
  // el trabajo `revisar` debe cortarlo en verde, antes de compilar Windows y Mac.
  const flujo = require('js-yaml').load(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'build.yml'), 'utf8'));
  const revisarFlujo = flujo.jobs.revisar.steps.map((p) => p.run || '').join('\n');
  for (const so of ['windows', 'mac']) {
    assert.equal(flujo.jobs[so].needs, 'revisar', `${so} espera a revisar la version`);
    assert.equal(flujo.jobs[so].if, "needs.revisar.outputs.compilar == 'true'", `${so} no compila si la version ya esta publicada`);
  }
  assert.deepEqual(flujo.jobs.publicar.needs, ['windows', 'mac']);
  assert.ok(/releases\/tags\/\$TAG/.test(revisarFlujo) && /compilar=false/.test(revisarFlujo) && /compilar=true/.test(revisarFlujo),
    'revisar pregunta por el Release publicado de esa etiqueta y decide si compilar');
  assert.ok(/--paginate/.test(flujo.jobs.publicar.steps.map((p) => p.run || '').join('\n')), 'los borradores se buscan en todas las paginas');
  ok('workflow: la etiqueta que crea GitHub al publicar el borrador ya no recompila ni falla; una version ya publicada se detecta antes de compilar');

  // ── Notificaciones: cuando avisar (backend/core/avisos.js) ──
  const { crearDetectorAuditoria, avisoCatalogo } = require('../backend/core/avisos');
  let reloj = 0;
  const det = crearDetectorAuditoria({ ahora: () => reloj });
  const filaA = (sprite, categoria, diferencia) => ({ sprite_id: sprite, tipo: 'suelo', categoria, diferencia });
  det.base('K', [filaA(1, 'sobrante', 2)]);
  assert.equal(det.revisar('K', [filaA(1, 'sobrante', 2)]), null, 'lo que ya habia al abrir la app no se avisa');
  let avA = det.revisar('K', [filaA(1, 'sobrante', 2), filaA(2, 'faltante', -1), filaA(3, 'no_registrado', 5)]);
  assert.deepEqual([avA.nuevas, avA.pendientes, avA.silencioso, avA.titulo], [1, 2, false, 'Auditoría de K']);
  assert.equal(avA.cuerpo, '1 furni tiene una diferencia nueva con Habbo (1 con faltantes). Haz clic para revisarlas.');
  assert.equal(det.revisar('K', [filaA(1, 'sobrante', 1), filaA(2, 'faltante', -1)]), null, 'resolver o achicar una diferencia no avisa');
  reloj = 60 * 1000;
  avA = det.revisar('K', [filaA(1, 'sobrante', 3), filaA(2, 'faltante', -1), filaA(4, 'ltd', 0)]);
  assert.deepEqual([avA.nuevas, avA.silencioso], [2, true], 'crecio un sobrante y hay un LTD nuevo; al minuto del aviso anterior, sin sonido');
  assert.match(avA.cuerpo, /^2 furnis tienen diferencias nuevas .*\(1 con sobrantes y 1 LTD con otro número\)/);
  reloj = 10 * 60 * 1000;
  assert.equal(det.revisar('K', [filaA(1, 'sobrante', 3)]), null);
  assert.equal(det.revisar('K', [filaA(1, 'sobrante', 3), filaA(2, 'faltante', -2)]).silencioso, false);
  assert.equal(avisoCatalogo({ anterior: null, version: 'b', nuevos: 5 }), null, 'la primera descarga del catalogo no avisa');
  assert.equal(avisoCatalogo({ anterior: 'a', version: 'b', nuevos: 0 }), null, 'una version sin furnis nuevos no avisa');
  assert.equal(avisoCatalogo({ anterior: 'a', version: 'b', nuevos: 3 }).cuerpo, '3 furnis nuevos llegaron al catálogo. Ya puedes buscarlos en la app.');
  ok('avisos: solo diferencias nuevas de la Auditoria (no lo que ya habia, ni al resolver; seguidas, sin sonido) y catalogos con furnis nuevos');
  {
    // ── La Auditoria con el Mercadillo: las reglas (backend/core/auditoria.js, v2.2.0) ──
    const { unirAuditoria, ACLARAR_MS, VIEJA_MS } = require('../backend/core/auditoria');
    const AH = Date.parse('2026-12-21T12:00:00Z');
    const hace = (min) => new Date(AH - min * 60000).toISOString();
    const filaU = (sprite, categoria, diferencia, extra = {}) => ({ sprite_id: sprite, tipo: 'suelo', furni_id: sprite, nombre: 'F' + sprite, categoria, diferencia, habbo: 0, app: 0, ...extra });
    const cajaU = (sprite, caso, unidades, extra = {}) => ({ sprite_id: sprite, tipo: 'suelo', furni_id: sprite, nombre: 'F' + sprite, numero_ltd: null, caso, unidades, primera_vez: hace(60), evento_en: null, freno: null, ...extra });
    const loteU = (id, cantidad, min = 5000) => ({ lote_id: id, cantidad, publicado_en: hace(min) });
    // Las dos fotos de hace 5 min, el inventario despues de la lectura.
    const casoU = (filas, furnis, extra = {}, m = {}) => unirAuditoria({ filas, recientes: [], ...extra,
      mercadillo: { leida_en: hace(5), recibido_en: hace(5), inventario_en: hace(4), errores: 0, resumen: { cuadran: 3 }, cuentas: [], quitadas: [], furnis, ...m } }, AH);
    const verU = (u) => ({ filas: u.filas.map((f) => [f.sprite_id, (f.mercado ? f.mercado.cajas : []).map((c) => c.caso + ':' + c.unidades + (c.aclarando ? '?' : ''))]),
      mercado: u.mercado.map((x) => [x.sprite_id, x.decide, x.cajas.map((c) => c.caso + ':' + c.unidades + (c.aclarando ? '?' : ''))]), aclarando: u.aclarando.map((x) => [x.sprite_id, x.caso, x.falta, x.unidades]), pendientes: u.pendientes });
    assert.deepEqual(verU(casoU([filaU(1, 'faltante', -1), filaU(9, 'no_registrado', 4)], [cajaU(1, 'sin_publicar', 1), cajaU(2, 'sin_oferta', 2, { lotes: [loteU(1, 2)] }), cajaU(3, 'dudoso', 1, { ofertas: [{ offer_id: 1 }] })])),
      { filas: [[1, ['sin_publicar:1']], [9, []]], mercado: [[2, true, ['sin_oferta:2']], [3, false, ['dudoso:1']]], aclarando: [], pendientes: 2 }, 'un furni, una tarjeta; lo dudoso no cuenta');
    // Que falta para aclararlo, y solo 10 minutos.
    const unoU = (furni, m, extra) => verU(casoU([], [furni], extra, m)).aclarando;
    assert.deepEqual(unoU(cajaU(1, 'sin_oferta', 1, { primera_vez: hace(3), lotes: [loteU(1, 1)] })), [[1, 'sin_oferta', 'venta', 1]]);
    assert.deepEqual(unoU(cajaU(1, 'sin_registrar', 1, { primera_vez: hace(3), ofertas: [{ offer_id: 1 }] }), { inventario_en: hace(20) }), [[1, 'sin_registrar', 'inventario', 1]]);
    assert.deepEqual(unoU(cajaU(1, 'sin_registrar', 1, { primera_vez: hace(3), ofertas: [{ offer_id: 1 }] }), { errores: 1 }), [[1, 'sin_registrar', 'completa', 1]]);
    assert.deepEqual(unoU(cajaU(1, 'sin_registrar', 1, { primera_vez: null, evento_en: hace(1), ofertas: [{ offer_id: 1 }] })), [[1, 'sin_registrar', 'lectura', 1]]);
    assert.deepEqual(unoU(cajaU(1, 'sin_registrar', 1, { primera_vez: hace(3), ofertas: [{ offer_id: 1 }] })), [], 'con las dos fotos al dia no hay nada que esperar');
    assert.deepEqual(unoU(cajaU(1, 'sin_oferta', 1, { primera_vez: hace(10), lotes: [loteU(1, 1)] })), [], 'a los 10 minutos ya es una diferencia');
    assert.equal(casoU([], [1, 2, 3].map((n) => cajaU(n, 'sin_oferta', 1, { primera_vez: hace([4, 9, 6][n - 1]), lotes: [loteU(n, 1)] }))).hasta, AH + 60000, 'la app vuelve a mirar cuando se cumple la primera');
    // Lo que se aclara explica toda la diferencia de la mano: la tarjeta espera. Si no la explica, se ve.
    const f2 = (dif) => casoU([filaU(1, 'faltante', dif)], [cajaU(1, 'sin_publicar', 1, { primera_vez: hace(2) })], {}, { inventario_en: hace(20) });
    assert.deepEqual([verU(f2(-1)).filas, verU(f2(-1)).aclarando, f2(-1).pendientes], [[], [[1, 'sin_publicar', 'inventario', 1]], 0]);
    assert.deepEqual([verU(f2(-3)).filas, f2(-3).pendientes], [[[1, ['sin_publicar:1?']]], 1]);
    // Un evento reciente aclara la tarjeta entera, salvo que ya haya algo firme en el Mercadillo.
    const rec = { recientes: [{ sprite_id: 1, en: hace(2) }] };
    assert.deepEqual(verU(casoU([filaU(1, 'faltante', -2)], [], rec)).aclarando, [[1, 'evento', 'inventario', 2]]);
    assert.equal(casoU([filaU(1, 'faltante', -2)], [cajaU(1, 'sin_publicar', 1)], rec).pendientes, 1);
    assert.equal(casoU([filaU(1, 'faltante', -2)], [], { recientes: [{ sprite_id: 1, en: hace(10) }] }).pendientes, 1);
    // Volvieron a la mano solo las que la mano tiene de mas; el resto ya no esta a la venta. Con numero LTD, tal cual.
    const lotesU = [loteU(1, 2), loteU(2, 3)];
    const v2 = (extra, ltd = null, dif = 1) => verU(casoU([filaU(1, ltd ? 'ltd' : 'sobrante', dif)], [cajaU(1, 'volvieron', 3, { lotes: lotesU, numero_ltd: ltd, ...extra }), cajaU(1, 'sin_oferta', 2, { lotes: lotesU, numero_ltd: ltd, ...extra })])).filas[0][1];
    assert.deepEqual([v2(), v2({}, 45, 0), v2({}, null, 9)], [['volvieron:1', 'sin_oferta:4'], ['volvieron:3', 'sin_oferta:2'], ['volvieron:3', 'sin_oferta:2']]);
    const partido = casoU([filaU(1, 'sobrante', 3)], [cajaU(1, 'volvieron', 3, { lotes: lotesU }), cajaU(1, 'sin_oferta', 2, { lotes: lotesU })]).filas[0].mercado.cajas;
    assert.deepEqual(partido.map((c) => c.lotes.map((l) => [l.lote_id, l.cantidad])), [[[1, 2], [2, 1]], [[2, 2]]], 'cada unidad en un solo sitio');
    // Lo publicado despues de leer el Mercadillo no lo puede juzgar esa lectura.
    const nueva = (min) => casoU([filaU(1, 'sobrante', 1)], [cajaU(1, 'volvieron', 1, { primera_vez: null, lotes: [loteU(7, 1, min)] })], {}, { leida_en: hace(60), cuentas: [{ sprite_id: 1, tipo: 'suelo', habbo: { mano: 1, venta: 0 }, app: { mano: 0, venta: 1 } }] });
    assert.deepEqual([verU(nueva(4)).aclarando, nueva(4).pendientes], [[[1, 'recien', 'lectura', 1]], 0]);
    assert.deepEqual([nueva(30).filas[0].mercado, nueva(30).pendientes], [{ cajas: [], venta: { habbo: 0, app: 1 }, nuevas: 1, siguen: 0 }, 1]);
    assert.deepEqual(verU(casoU([], [cajaU(1, 'sin_oferta', 2, { lotes: [loteU(1, 1), loteU(7, 1, 4)] })], {}, { leida_en: hace(60) })).mercado, [[1, true, ['sin_oferta:1', 'recien:1?']]]);
    const siguenU = casoU([filaU(1, 'sobrante', 1)], [cajaU(1, 'volvieron', 1, { lotes: [loteU(1, 1)] })], {}, { cuentas: [{ sprite_id: 1, tipo: 'suelo', habbo: { mano: 1, venta: 2 }, app: { mano: 0, venta: 3 } }] });
    assert.equal(siguenU.filas[0].mercado.siguen, 2, 'de las 3 publicadas, 1 volvio');
    // Sin registrar: ni lo que quitaste ni lo que la app ya vendio.
    const sr = (extra) => verU(casoU([], [cajaU(1, 'sin_registrar', 3, { ofertas: [{ offer_id: 1 }, { offer_id: 2, quitada: extra.quitadas > 0 }, { offer_id: 3 }], ...extra })])).mercado.map((x) => x[2][0]);
    assert.deepEqual([sr({}), sr({ quitadas: 1 }), sr({ quitadas: 1, vendidas_despues: 1 }), sr({ quitadas: 1, vendidas_despues: 2 })], [['sin_registrar:3'], ['sin_registrar:2'], ['sin_registrar:1'], []]);
    assert.deepEqual([casoU([], [], {}, { leida_en: hace(180) }).mercadillo.vieja, casoU([], [], {}, { leida_en: hace(179) }).mercadillo.vieja, VIEJA_MS, ACLARAR_MS], [true, false, 3 * 3600000, 600000], 'sin cambios, el Sniper la manda cada hora');
    // Sin foto del Mercadillo, la Auditoria de siempre: lo reciente no se aclara.
    const sinFoto = [filaU(1, 'sobrante', 2), filaU(2, 'sin_keko', 1)];
    assert.deepEqual(unirAuditoria({ filas: sinFoto, ...rec, mercadillo: null }, AH), { filas: sinFoto, mercado: [], aclarando: [], hasta: null, mercadillo: null, pendientes: 1 });
    // Los avisos: tambien lo del Mercadillo que pide una decision; lo que se aclara, no, y si queda en lo que ya se sabia, tampoco.
    const detM = crearDetectorAuditoria({ ahora: () => 0 });
    const avisaU = (u) => { const a = detM.revisar('K', u.filas, u); return a && [a.nuevas, a.pendientes, a.cuerpo.replace(/^.*\((.*)\).*$/, '$1')]; };
    detM.base('K', [], {});
    const enVenta = (n, extra) => casoU([], [cajaU(1, 'sin_oferta', n, { lotes: [loteU(1, n)], ...extra })]);
    assert.equal(avisaU(enVenta(1, { primera_vez: hace(1) })), null, 'se esta aclarando');
    assert.deepEqual(avisaU(enVenta(1)), [1, 1, '1 en el Mercadillo']);
    assert.equal(avisaU(enVenta(1)), null);
    assert.equal(avisaU(enVenta(1, { primera_vez: hace(1) })), null);
    assert.equal(avisaU(enVenta(1)), null, 'volvio a lo que ya se sabia');
    assert.deepEqual(avisaU(enVenta(2)), [1, 1, '1 en el Mercadillo']);
    assert.equal(avisaU(casoU([], [cajaU(5, 'dudoso', 1, { ofertas: [{ offer_id: 1 }] })])), null, 'lo dudoso no avisa');
    assert.deepEqual(avisaU(casoU([filaU(4, 'faltante', -1)], [cajaU(4, 'sin_publicar', 1)])), [1, 1, '1 con faltantes'], 'la misma diferencia, una sola vez');
    assert.equal(avisaU(casoU([filaU(4, 'faltante', -1)], [])), null);
    assert.deepEqual(avisaU(casoU([filaU(4, 'faltante', -1)], [cajaU(4, 'sin_publicar', 1), cajaU(4, 'precio_distinto', 2)])), [1, 1, '1 con faltantes'], 'en la misma tarjeta, algo mas del Mercadillo');
    ok('la Auditoria con el Mercadillo, las reglas: un furni en una sola tarjeta; lo recien movido se aclara 10 minutos como mucho (y dice que falta); volvio a la mano solo lo que sobra en ella; la lectura no juzga lo publicado ni lo vendido despues, ni lo que quitaste; los avisos no repiten lo que ya se sabia; sin foto del Mercadillo, como siempre');

    // Lo que dice la pantalla (public/js/core/auditoria.js) y que dibuja todos los casos.
    const am = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'auditoria.js')).href);
    const lotesAm = [{ lote_id: 4, cantidad: 2, publicado_en: '2026-12-20T10:00:00Z' }, { lote_id: 7, cantidad: 3, publicado_en: '2026-12-19T10:00:00Z' }];
    assert.deepEqual([am.tomarLotes(lotesAm, 1), am.tomarLotes(lotesAm, 4), am.tomarLotes(lotesAm, 9)],
      [[{ lote_id: 4, cantidad: 1 }], [{ lote_id: 4, cantidad: 2 }, { lote_id: 7, cantidad: 2 }], [{ lote_id: 4, cantidad: 2 }, { lote_id: 7, cantidad: 3 }]]);
    assert.deepEqual([am.desdeCuando(lotesAm), am.desdeCuando([{ publicado_en: null }]), am.desdeCuando([])], ['2026-12-19T10:00:00Z', null, null]);
    const ofAm = (id, precio, ltd = null) => ({ offer_id: id, precio, numero_ltd: ltd });
    assert.deepEqual(am.porPrecio([ofAm(1, 20), ofAm(2, 15), ofAm(3, 20, 8), ofAm(4, 20), ofAm(5, 20, 3)]).map((g) => [g.precio, g.numero_ltd, g.ofertas.map((o) => o.offer_id)]),
      [[20, null, [1, 4]], [15, null, [2]], [20, 3, [5]], [20, 8, [3]]], 'mismo precio, juntas; cada LTD, solo');
    // Un faltante con parte a la venta: vender, mover o borrar solo toca lo demas (y nunca el LTD que esta a la venta).
    const faltaAm = { categoria: 'faltante', diferencia: -3, ltds_faltantes: [5, 6], lotes_ltd_faltantes: [{ lote_id: 1, numero_ltd: 5 }, { lote_id: 2, numero_ltd: 6 }] };
    const conCajas = (cajas) => am.sinExplicar({ ...faltaAm, mercado: { cajas } });
    assert.equal(am.sinExplicar(faltaAm), faltaAm);
    assert.equal(conCajas([{ caso: 'sin_registrar', unidades: 2 }]).diferencia, -3);
    const quedaAm = conCajas([{ caso: 'sin_publicar', unidades: 1, numero_ltd: 5 }, { caso: 'sin_publicar', unidades: 1, numero_ltd: null, aclarando: {} }]);
    assert.deepEqual([quedaAm.diferencia, quedaAm.ltds_faltantes, quedaAm.lotes_ltd_faltantes], [-1, [6], [{ lote_id: 2, numero_ltd: 6 }]]);
    assert.equal(conCajas([{ caso: 'sin_publicar', unidades: 4 }]).diferencia, 0);
    // Por que no lo hizo sola; y con un aviso del Sniper mas nuevo que la lectura, sin boton.
    const cajaAm = (caso, freno, extra = {}) => ({ caso, freno, unidades: 1, habbo: { mano: 1, venta: 1 }, app: { mano: 4, venta: 0 }, evento_en: null, ...extra });
    assert.match(am.porque(cajaAm('sin_publicar', 'no_cuadra')), /en Habbo hay 2 en total y en la app 4/);
    assert.match(am.porque(cajaAm('sin_publicar', 'foto_incompleta')), /incompleta/);
    assert.match(am.porque(cajaAm('precio_distinto', 'ltd_sin_numero')), /qué número/);
    assert.match(am.porque(cajaAm('sin_publicar', 'evento_posterior')), /después de las fotos/);
    assert.match(am.porque(cajaAm('sin_publicar', null)), /todavía|Por ahora/);
    // En la 2.2.0 nada del Mercadillo se corrige solo: ningun texto insinua que otras veces si.
    for (const freno of ['no_cuadra', 'foto_incompleta', 'ltd_sin_numero', 'evento_posterior', null]) {
      for (const caso of ['sin_publicar', 'precio_distinto']) assert.doesNotMatch(am.porque(cajaAm(caso, freno)), /no lo hizo sola/i, caso + ' ' + freno);
    }
    assert.match(am.porque(cajaAm('volvieron', 'solo_aviso', { unidades: 2 })), /venderse 2 y llegarte otras 2/);
    assert.deepEqual([am.porque(cajaAm('sin_oferta', 'solo_aviso')), am.porque(cajaAm('sin_registrar', 'solo_aviso')), am.porque(cajaAm('dudoso', 'solo_aviso'))], [null, null, null]);
    const conEvento = (caso) => am.hayQueEsperar(cajaAm(caso, null, { evento_en: '2026-12-21T10:00:00Z' }));
    assert.deepEqual(['sin_publicar', 'precio_distinto', 'sin_registrar', 'volvieron', 'sin_oferta', 'dudoso'].map(conEvento), [true, true, true, false, false, false]);
    assert.match(am.porque(cajaAm('sin_publicar', 'no_cuadra', { evento_en: '2026-12-21T10:00:00Z' })), /espera a la siguiente lectura/);
    const camAm = (que, precio, extra = {}) => ({ que, precio, cantidad: 1, numero_ltd: null, ...extra });
    assert.deepEqual([am.textoCorregir([camAm('precio', 900, { numero_ltd: 112 })]), am.textoCorregir([camAm('hora', 9, { numero_ltd: 3 })]), am.textoCorregir([camAm('hora', 9), camAm('hora', 8)]), am.textoCorregir([camAm('precio', 38), camAm('precio_y_hora', 38)]), am.textoCorregir([camAm('precio', 38), camAm('precio', 40)])],
      ['Es el #112: poner número y precio', 'Es el #3: poner número', 'Poner la hora de Habbo', { precio: 38 }, 'Poner los precios de Habbo']);
    assert.deepEqual(am.textoAclarando({ caso: 'sin_publicar', falta: 'inventario' }), { que: 'salió a la venta', falta: 'falta la siguiente foto del inventario' });
    // Los casos, los «falta» y las rutas que manda la base o el servidor existen en la pantalla.
    const leePub = (...p) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', ...p), 'utf8');
    const piezas = leePub('componentes', 'AuditoriaMercadillo.js'); const textosAm = leePub('core', 'auditoria.js'); const vistaAm = leePub('vistas', 'Auditoria.js');
    for (const caso of ['sin_publicar', 'volvieron', 'sin_oferta', 'sin_registrar', 'precio_distinto']) assert.ok(piezas.includes("c.caso === '" + caso + "'"), 'falta dibujar ' + caso);
    for (const caso of ['sin_publicar', 'volvieron', 'sin_oferta', 'sin_registrar', 'precio_distinto', 'dudoso', 'recien', 'evento']) assert.match(textosAm, new RegExp(caso + ": '"));
    for (const falta of ['completa', 'lectura', 'inventario', 'venta']) assert.match(textosAm, new RegExp(falta + ": '"));
    const rutasAm = fs.readFileSync(path.join(__dirname, '..', 'backend', 'routes', 'api.js'), 'utf8');
    const usadas = [...new Set([...(piezas + vistaAm).matchAll(/\/api\/auditoria\/mercadillo\/\w+/g)].map((x) => x[0]))].sort();
    assert.deepEqual(usadas, ['agregar', 'corregir', 'publicar', 'quitar', 'resolver'].map((x) => '/api/auditoria/mercadillo/' + x));
    for (const u of usadas) assert.ok(rutasAm.includes("r.post('" + u + "'"), u);
    // «Borrar» y compania, con lo que queda por explicar, no con toda la diferencia.
    assert.match(vistaAm, /var queda = f\.categoria === 'faltante' \? sinExplicar\(f\) : f;\s+var falta = -queda\.diferencia;/);
    assert.match(vistaAm, /formDe\(queda, abiertoAqui\)/);
    ok('la Auditoria con el Mercadillo en la pantalla: por que la app no lo hizo sola, las ofertas juntas por precio (cada LTD, solo), que lotes toca cada boton; vender, mover o borrar un faltante no toca lo que esta a la venta; con un aviso del Sniper mas nuevo que la lectura, a esperar; todos los casos se dibujan y cada boton tiene su ruta');
  }
  const { crearAvisosVentas } = require('../backend/core/avisos');
  let relojV = 0;
  const avV = crearAvisosVentas({ ahora: () => relojV });
  const ventaAv = (extra) => ({ keko: 'Sol_Demo', nombre: 'Corona Estrella', precio: 128, ganancia_cr: 10, por_asignar: false, ...extra });
  let aV = avV.avisar([ventaAv()]);
  assert.deepEqual([aV.length, aV[0].titulo, aV[0].cuerpo, aV[0].silencioso, aV[0].destino],
    [1, 'Vendido en Sol_Demo', '1 × Corona Estrella a 128 c · +10 c de ganancia', false, { vista: 'inventario', filtro: 'vendido', keko: 'Sol_Demo' }]);
  relojV = 30 * 1000;
  aV = avV.avisar([ventaAv(), ventaAv(), ventaAv({ nombre: 'Cama Criogénica Negra', numero_ltd: 1475, precio: 210, ganancia_cr: 5 }), ventaAv({ keko: '-DemoNoche', nombre: 'Trono HC', ganancia_cr: -3 })]);
  assert.deepEqual(aV.map((a) => [a.titulo, a.cuerpo, a.silencioso]), [
    ['Vendido en Sol_Demo: 3 ventas', '2 × Corona Estrella y 1 × Cama Criogénica Negra #1475 · +25 c de ganancia', true],
    ['Vendido en -DemoNoche', '1 × Trono HC a 128 c · 3 c de pérdida', false]], 'un aviso por keko; el segundo de Sol_Demo en 2 min, sin sonido');
  aV = avV.avisar([ventaAv({ por_asignar: true, nombre: null, sprite_id: 98765, ganancia_cr: null, precio: 300 })]);
  assert.deepEqual([aV[0].titulo, aV[0].cuerpo, aV[0].destino.filtro],
    ['Venta por asignar en Sol_Demo', '1 × un furni sin registrar (sprite 98765) a 300 c: no se supo de qué lote salió. Ábrela para asignarla.', 'por_asignar']);
  aV = avV.avisar([ventaAv(), ventaAv({ por_asignar: true }), ventaAv({ por_asignar: true, nombre: 'Trono HC' })]);
  assert.deepEqual([aV[0].titulo, aV[0].cuerpo, aV[0].destino.filtro], ['Vendido en Sol_Demo: 3 ventas', '1 × Corona Estrella · +10 c de ganancia · 2 quedaron por asignar', 'por_asignar']);
  aV = avV.avisar(['A', 'B', 'C', 'D', 'E'].map((x) => ventaAv({ nombre: 'Furni ' + x })));
  assert.equal(aV[0].cuerpo, '1 × Furni A, 1 × Furni B y 3 furnis más · +50 c de ganancia', 'una lista larga se resume');
  ok('avisos de ventas del Sniper: uno por keko y rafaga (lo vendido agrupado, LTD con su numero, ganancia o perdida; las por asignar abren la bandeja); seguidos, sin sonido');

  // ── Avisos de lo que vuelve del Mercadillo (migracion 20261017000000) ──
  const { crearAvisosRegresos } = require('../backend/core/avisos');
  let relojR = 0;
  const avR = crearAvisosRegresos({ ahora: () => relojR });
  const regAv = (extra) => ({ keko: 'Sol_Demo', nombre: 'Trono HC', sprite_id: 4623, cantidad: 1, ltds: [], ...extra });
  let aR = avR.avisar([regAv()]);
  assert.deepEqual([aR.length, aR[0].titulo, aR[0].cuerpo, aR[0].breve, aR[0].silencioso, aR[0].destino, aR[0].unidades], [1, 'Volvió del Mercadillo en Sol_Demo',
    '1 × Trono HC: su oferta caducó sin venderse. Ya está en Comprado, listo para publicarlo otra vez.', 'Volvió del Mercadillo en Sol_Demo: 1 × Trono HC', false,
    { vista: 'inventario', filtro: 'comprado', keko: 'Sol_Demo', lotes: [] }, 1]);
  assert.deepEqual(avR.avisar([regAv({ lotes: [41, 42] }), regAv({ lotes: [42, 43] })])[0].destino.lotes, [41, 42, 43], '«Ver» ilumina los lotes donde quedo lo que volvio');
  relojR = 60 * 1000;
  aR = avR.avisar([regAv({ cantidad: 2 }), regAv({ nombre: 'Cama Criogénica Negra', ltds: [1475] }), regAv({ keko: '-DemoNoche', nombre: null, sprite_id: 98765 })]);
  assert.deepEqual(aR.map((a) => [a.titulo, a.cuerpo, a.silencioso]), [
    ['Volvieron 3 furnis del Mercadillo en Sol_Demo', '2 × Trono HC y 1 × Cama Criogénica Negra #1475: sus ofertas caducaron sin venderse. Ya están en Comprado, listos para publicarlos otra vez.', true],
    ['Volvió del Mercadillo en -DemoNoche', '1 × un furni sin registrar (sprite 98765): su oferta caducó sin venderse. Ya está en Comprado, listo para publicarlo otra vez.', false]],
    'un aviso por keko y por rafaga, por unidades; el segundo de Sol_Demo en 2 min, sin sonido');
  relojR = 4 * 60 * 1000;
  assert.equal(avR.avisar([regAv()])[0].silencioso, false, 'pasados 2 minutos, con sonido otra vez');
  assert.deepEqual(avR.avisar([]), []);
  ok('avisos de lo que vuelve del Mercadillo: uno por keko y rafaga, con lo que volvio y cuantas unidades (LTD con su numero, sin registrar con su sprite); abren Comprado de ese keko; seguidos, sin sonido');

  // ── Ventas del Sniper en la interfaz (public/js/core/ventas.js) ──
  // ── Caducidad de las ofertas del Mercadillo (public/js/core/caducidad.js, v1.10.0) ──
  const cad = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'caducidad.js')).href);
  const HC = 3600000;
  const AHORA_C = Date.parse('2026-10-08T12:00:00Z');
  const pubC = (id, horas, extra) => ({ id, estado: 'publicado', cantidad: 1, publicado_por: 'sniper', publicado_en: horas === null ? null : new Date(AHORA_C - horas * HC).toISOString(), ...extra });
  assert.equal(cad.DIAS_CADUCIDAD, 7);
  assert.deepEqual([cad.restante(pubC(1, 167), AHORA_C), cad.restante(pubC(1, 170), AHORA_C), cad.restante(pubC(1, null), AHORA_C), cad.restante({ estado: 'comprado' }, AHORA_C)],
    [HC, -2 * HC, null, null]);
  assert.deepEqual([pubC(1, 167.99), pubC(1, 168), pubC(1, null), { estado: 'comprado', publicado_en: null }].map((l) => cad.caducada(l, AHORA_C)), [false, true, true, false],
    'el borde exacto ya caduco; sin fecha, caducada (como oferta_caducada); lo que no esta publicado, nunca');
  assert.deepEqual([pubC(1, 10), pubC(1, 200), pubC(1, 10, { publicado_por: 'manual' }), pubC(1, 10, { publicado_por: null }), { id: 1, estado: 'comprado' }].map((l) => cad.retirable(l, AHORA_C)),
    [false, true, true, false, false], 'se retira lo tuyo y lo del Sniper ya caducado (sin publicado_por cuenta como del Sniper)');
  assert.deepEqual(cad.ordenRetiro([pubC(5, 300), pubC(3, 200), pubC(9, 2, { publicado_por: 'manual' }), pubC(4, null), pubC(8, 2, { publicado_por: 'manual' })]).map((l) => l.id),
    [8, 9, 4, 5, 3], 'retirar_furni: lo tuyo primero (por fecha y luego id); despues lo del Sniper, sin fecha primero');
  assert.deepEqual(cad.ordenDevolver([
    { lote_id: 7, keko: null, caducada: true, publicado_en: '2026-09-01T00:00:00Z', cantidad: 1, devolvible: true },
    { lote_id: 6, keko: 'K', caducada: false, publicado_en: '2026-10-05T00:00:00Z', cantidad: 1, devolvible: true },
    { lote_id: 5, keko: 'K', caducada: true, publicado_en: '2026-09-20T00:00:00Z', cantidad: 2, devolvible: true },
    { lote_id: 4, keko: 'K', caducada: false, publicado_en: '2026-10-04T00:00:00Z', cantidad: 1, devolvible: false }]).map((l) => l.lote_id),
    [5, 6, 7], 'devolver_del_mercadillo: el keko antes que lo sin keko, lo caducado antes; un LTD que la foto no trae, nunca');
  assert.equal(cad.unidadesCaducadas([pubC(1, 200, { cantidad: 2 }), pubC(2, 10, { cantidad: 5 }), pubC(3, 300, { publicado_por: 'manual' })], AHORA_C), 3);
  let fc = cad.caducidadDeFila([pubC(1, 160, { cantidad: 2 }), pubC(2, 100), pubC(3, 200), pubC(4, 167.5, { publicado_por: 'manual' })], AHORA_C);
  assert.deepEqual([fc.unidades, fc.caducadas, fc.proxima.lote.id, fc.proxima.ms, fc.reciente], [4, 1, 1, 8 * HC, null],
    'la columna Caducidad: solo lo del Sniper (la del manual vence antes, pero no cuenta); la vigente mas proxima');
  fc = cad.caducidadDeFila([pubC(1, 200), pubC(2, 170)], AHORA_C);
  assert.deepEqual([fc.proxima, fc.caducadas, fc.reciente.lote.id, fc.reciente.ms], [null, 2, 2, -2 * HC], 'todo caducado: la que caduco hace menos');
  assert.deepEqual(cad.caducidadDeFila([pubC(1, 10, { publicado_por: 'manual' })], AHORA_C), { unidades: 0, caducadas: 0, proxima: null, reciente: null }, 'lo tuyo: sin dato (un guion)');
  assert.deepEqual([3 * 24 * HC + 4 * HC + 59000, 22 * HC + 41 * 60000, 41 * 60000, 30000, -2 * 24 * HC, 5 * HC].map(cad.textoTiempo),
    ['3 d 4 h', '22 h 41 min', '41 min', 'menos de 1 min', '2 d', '5 h']);
  assert.deepEqual([cad.pronto(23 * HC), cad.pronto(25 * HC), cad.pronto(-HC), cad.pronto(null)], [true, false, false, false]);
  assert.deepEqual([cad.vence(pubC(1, 0)), cad.vence(pubC(1, null))], [AHORA_C + 168 * HC, null]);
  ok('caducidad de las ofertas: 168 h exactas (sin fecha, caducada); que se puede retirar y en que orden (el de retirar_furni y devolver_del_mercadillo); la columna Caducidad solo con lo del Sniper; «3 d 4 h»');

  // ── El aviso de furnis fantasma en la interfaz (public/js/core/fantasmas.js, v1.10.1) ──
  {
    const fzi = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'fantasmas.js')).href);
    const fila = (keko, lotes, unidades, reciente = true) => ({ keko, lotes_fantasma: lotes, unidades, inventario_reciente: reciente, inventario_en: '2026-10-08T12:00:00Z' });
    const r = { disponible: true, unidades: 6, fantasmas: [fila('Sol_Demo', [84, 83], 2), fila('-DemoNoche', [105], 2, false), fila('Sol_Demo', [9], 2)] };
    assert.equal(fzi.firmaFantasmas(r), '9,83,84,105', 'la firma: los lotes, ordenados como numeros');
    assert.deepEqual([fzi.avisoVisible(r, ''), fzi.avisoVisible(r, '9,83,84,105'), fzi.avisoVisible(r, '83,84,105'), fzi.avisoVisible({ disponible: true, unidades: 0, fantasmas: [] }, ''),
      fzi.avisoVisible({ disponible: false, unidades: 3, fantasmas: [fila('Sol_Demo', [5], 3)] }, ''), fzi.avisoVisible(null, '')], [true, false, true, false, false, false],
      '«Ahora no» lo oculta hasta que la lista cambie; sin fantasmas o sin datos, no sale');
    const ids = fzi.idsFantasma(r);
    assert.deepEqual([ids.size, ids.has(83), fzi.unidadesFantasma([{ id: 83, cantidad: 1 }, { id: '84', cantidad: '2' }, { id: 7, cantidad: 5 }], ids), fzi.unidadesFantasma([{ id: 83, cantidad: 1 }], new Set())],
      [4, true, 3, 0]);
    assert.deepEqual(fzi.porKeko(r).map((g) => [g.keko, g.filas.length, g.unidades, g.reciente]), [['Sol_Demo', 2, 4, true], ['-DemoNoche', 1, 2, false]], 'por keko, en el orden en que llegan');
    assert.deepEqual(fzi.textoAviso(r), { titulo: 'Tienes 6 furnis fantasma de antes de la 1.10.0', kekos: ['Sol_Demo', '-DemoNoche'] });
    assert.equal(fzi.textoAviso({ unidades: 1, fantasmas: [fila('Sol_Demo', [1], 1)] }).titulo, 'Tienes 1 furni fantasma de antes de la 1.10.0');
    const guardado = {};
    const almacenFz = { getItem: (k) => guardado[k] || null, setItem: (k, v) => { guardado[k] = v; } };
    fzi.guardarAhoraNo(almacenFz, '9,83');
    const roto = { getItem: () => { throw new Error('bloqueado'); }, setItem: () => { throw new Error('bloqueado'); } };
    assert.deepEqual([fzi.leerAhoraNo(almacenFz), fzi.leerAhoraNo(roto), fzi.leerAhoraNo(null), guardado[fzi.CLAVE_AHORA_NO]], ['9,83', '', '', '9,83']);
    fzi.guardarAhoraNo(roto, 'x');
    ok('aviso de furnis fantasma en la interfaz: «Ahora no» lo oculta hasta que cambie la lista (firma de lotes), las etiquetas cuentan las unidades fantasma de una fila, la ventana agrupa por keko y nada falla sin almacenamiento');
  }

  const ventasJs = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'ventas.js')).href);
  const lotesV = [
    { id: 1, furni_id: 10, estado: 'publicado', keko: 'Sol_Demo', precio_lista: 128, publicado_en: '2026-09-30T02:00:00Z' },
    { id: 2, furni_id: 10, estado: 'publicado', keko: null, precio_lista: 128, publicado_en: '2026-09-29T02:00:00Z' },
    { id: 3, furni_id: 10, estado: 'publicado', keko: 'Bodega', precio_lista: 128, publicado_en: '2026-09-28T02:00:00Z' },
    { id: 4, furni_id: 10, estado: 'publicado', keko: 'sol_demo', precio_lista: 140, publicado_en: '2026-09-27T02:00:00Z' },
    { id: 5, furni_id: 11, estado: 'publicado', keko: 'Sol_Demo', precio_lista: 210, numero_ltd: 1600 },
    { id: 6, furni_id: 10, estado: 'vendido', keko: 'Sol_Demo', vendido_por: 'sniper' },
  ];
  assert.deepEqual(ventasJs.candidatosDeVenta({ furni_id: 10, keko: 'SOL_DEMO', precio: 128 }, lotesV, []).map((c) => c.lote.id), [1, 4, 2],
    'solo ese keko (sin distinguir mayusculas) o sin keko, nunca Bodega; el keko antes que lo sin keko y el mismo precio primero');
  const ltdV = ventasJs.candidatosDeVenta({ furni_id: 11, keko: 'Sol_Demo', precio: 210, numero_ltd: 1601 }, lotesV, []);
  assert.deepEqual([ltdV.length, ltdV[0].bloqueado, ltdV[0].motivo], [1, true, 'Es el LTD #1600 y la venta fue del #1601: no puede ser este.']);
  assert.deepEqual(ventasJs.candidatosDeVenta({ furni_id: null, sprite_id: 77, tipo: null, keko: 'Sol_Demo', precio: 128 }, lotesV, [{ id: 10, sprite_id: 77, tipo: 'suelo' }]).map((c) => c.lote.id),
    [1, 4, 2], 'sin furni_id (la app no lo tenia al llegar): por su sprite');
  assert.deepEqual([ventasJs.kekoConVentasSniper(lotesV, [], 'SOL_demo'), ventasJs.kekoConVentasSniper(lotesV, [], 'Bodega'),
    ventasJs.kekoConVentasSniper(lotesV, [{ keko: 'Bodega' }], 'bodega'), ventasJs.kekoConVentasSniper(lotesV, [], null)], [true, false, true, false],
    'el «Vendido» a mano pregunta solo en un keko cuyo Sniper ya registra ventas (o tiene alguna por asignar)');
  const ahoraV = new Date(2026, 9, 1, 15, 0).getTime();
  assert.equal(ventasJs.cuandoVenta(new Date(2026, 9, 1, 4, 19).toISOString(), ahoraV), 'hoy a las 04:19');
  assert.equal(ventasJs.cuandoVenta(new Date(2026, 8, 30, 23, 5).toISOString(), ahoraV), 'ayer a las 23:05');
  assert.match(ventasJs.cuandoVenta(new Date(2026, 8, 28, 9, 0).toISOString(), ahoraV), /^28 .* a las 09:00$/);
  assert.deepEqual(ventasJs.nombreVentaPendiente({ furni_id: null, sprite_id: 98765 }, []), { nombre: 'Sprite 98765', classname: null, revision: null, registrado: false });
  assert.equal(ventasJs.nombreVentaPendiente({ furni_id: null, sprite_id: 77, tipo: 'suelo' }, [{ id: 10, sprite_id: 77, tipo: 'suelo', nombre: 'Corona' }]).nombre, 'Corona',
    'un furni que registraste despues de la venta toma su nombre');
  assert.equal(ventasJs.ventaDelSniper(lotesV[5]), true);
  ok('ventas del Sniper en la interfaz: a que lotes se puede asignar una venta (su keko o sin keko, el LTD con otro numero bloqueado, en el orden de la base), cuando pregunta el «Vendido» a mano y «hoy a las 04:19»');

  // ── Inventario agrupado por furni y encabezado C (public/js/core/grupos.js, v1.8.0) ──
  const gruposJs = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'grupos.js')).href);
  const comG = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'comision.js')).href);
  const cmp = (o) => Object.assign({ nombre: 'Cara con Cicatrices', furni_id: 1, estado: 'comprado' }, o);
  const compradosG = [
    cmp({ id: 11, cantidad: 3, precio_compra_cr: 25, costo_total_cr: 75, fecha_compra: '2026-09-20', pendiente: true }),
    cmp({ id: 12, cantidad: 6, precio_compra_cr: 22, costo_total_cr: 132, fecha_compra: '2026-09-10' }),
    cmp({ id: 9, cantidad: 4, precio_compra_cr: 30, costo_total_cr: 120, fecha_compra: '2026-09-10' }),
    cmp({ id: 14, cantidad: 2, moneda_compra: 'lingos', precio_compra: 0.5, precio_compra_cr: 25, costo_total_cr: 50, fecha_compra: null }),
    cmp({ id: 13, furni_id: 2, nombre: 'Pato HC', cantidad: 1, precio_compra_cr: 100, costo_total_cr: 100, fecha_compra: '2026-09-25', numero_ltd: 7 }),
    cmp({ id: 15, furni_id: 2, nombre: 'Pato HC', cantidad: 1, precio_compra_cr: 120, costo_total_cr: 120, fecha_compra: '2026-09-26', numero_ltd: 9 }),
    cmp({ id: 16, furni_id: 3, nombre: 'Trono', cantidad: '2', precio_compra_cr: '480', costo_total_cr: '960', fecha_compra: '2026-09-30' }),
  ];
  const gC = gruposJs.agruparPorFurni(compradosG, 'comprado');
  assert.deepEqual(gC.map((g) => [g.nombre, g.lotes.map((l) => l.id)]), [['Cara con Cicatrices', [14, 9, 12, 11]], ['Trono', [16]], ['Pato HC', [13, 15]]],
    'grupos: el que tiene algo por revisar primero, luego el mas reciente; lotes en el orden de publicar_furni (sin fecha primero, mismo dia por id)');
  const caraG = gC[0];
  assert.deepEqual([caraG.unidades, caraG.costo, Math.round(caraG.compraProm * 100) / 100, caraG.compraMin, caraG.compraMax, caraG.porRevisar, caraG.unidadesPorRevisar, caraG.primero],
    [15, 377, 25.13, 22, 30, 1, 3, 14], 'totales en creditos (el lote en lingos ya convertido); «1º en salir» = el mas antiguo');
  assert.deepEqual([gC[1].unidades, gC[1].costo, gC[2].ltds, gC[2].primero], [2, 960, [7, 9], 13], 'numeros que llegan como texto y los LTD del grupo');
  assert.equal(gruposJs.agruparPorFurni([cmp({ id: 20, cantidad: 1, precio_compra_cr: 5, fecha_compra: '2026-09-01', pendiente: true }),
    cmp({ id: 21, cantidad: 1, precio_compra_cr: 5, fecha_compra: '2026-09-05' })], 'comprado')[0].primero, 21, 'lo por revisar nunca es el 1º en salir (publicar_furni no lo toca)');
  const franjaG = gruposJs.franjaPrecios(caraG);
  assert.deepEqual([franjaG.min, franjaG.max, Math.round(franjaG.posPromedio * 10) / 10, franjaG.puntos.map((p) => [p.id, p.pos, p.tam, p.pendiente])],
    [22, 30, 39.2, [[14, 37.5, 11, false], [9, 100, 15, false], [12, 0, 18, false], [11, 37.5, 13, true]]], 'franja: cada lote en su precio (mas unidades, punto mas grande) y el promedio');
  assert.equal(gruposJs.franjaPrecios(gC[1]), null, 'un solo precio: sin franja');
  const pub = (o) => Object.assign({ nombre: 'Cara con Cicatrices', furni_id: 1, estado: 'publicado', moneda_lista: 'creditos' }, o);
  const publicadosG = [
    pub({ id: 31, cantidad: 2, precio_compra_cr: 22, costo_total_cr: 44, precio_lista_cr: 45, publicado_en: '2026-10-01T10:00:00Z', ganancia_cr: 44 }),
    pub({ id: 30, cantidad: 3, precio_compra_cr: 24, costo_total_cr: 72, precio_lista_cr: 45, publicado_en: '2026-10-01T10:00:00Z', ganancia_cr: 60 }),
    pub({ id: 32, cantidad: 1, precio_compra_cr: 26, costo_total_cr: 26, precio_lista_cr: 49, publicado_en: null, ganancia_cr: 22 }),
    pub({ id: 33, cantidad: 1, precio_compra_cr: 25, costo_total_cr: 25, moneda_lista: 'lingos', precio_lista: 1, precio_lista_cr: 50, publicado_en: '2026-10-02T01:00:00Z', ganancia_cr: 25 }),
  ];
  const gP = gruposJs.agruparPorFurni(publicadosG, 'publicado')[0];
  assert.deepEqual([gP.lotes.map((l) => l.id), gP.listas, gP.neto, gP.ganancia, Math.round(gP.margen * 1000) / 1000, gP.primero],
    [[32, 30, 31, 33], [45, 49, 50], 318, 151, 0.904, null], 'publicado: orden de vender_furni, precios de lista, lo que entraria (el lingo sin comision), ganancia y margen');
  assert.equal(gP.neto, comG.resumenPublicado(publicadosG).neto, 'lo que entraria = el neto de resumenPublicado (el del Mercadillo)');
  const ven = (o) => Object.assign({ nombre: 'Cara con Cicatrices', furni_id: 1, estado: 'vendido' }, o);
  const vendidosG = [
    ven({ id: 40, cantidad: 1, precio_compra_cr: 22, costo_total_cr: 22, precio_venta_cr: 44, ganancia_cr: 22, vendido_en: '2026-10-01T20:00:00Z', vendido_por: 'sniper' }),
    ven({ id: 42, cantidad: 2, precio_compra_cr: 25, costo_total_cr: 50, precio_venta_cr: 40, comision_pagada_cr: 1, ganancia_cr: 30, vendido_en: null, fecha_venta: '2026-09-28', vendido_por: 'manual' }),
    ven({ id: 41, cantidad: 1, precio_compra_cr: 21, costo_total_cr: 21, precio_venta_cr: 44, ganancia_cr: 23, vendido_en: '2026-10-02T03:10:00Z', vendido_por: 'sniper' }),
    ven({ id: 43, furni_id: 2, nombre: 'Pato HC', cantidad: 1, precio_compra_cr: 95, costo_total_cr: 95, precio_venta_cr: 130, ganancia_cr: 35, fecha_venta: '2026-09-30' }),
  ];
  const gV = gruposJs.agruparPorFurni(vendidosG, 'vendido');
  assert.deepEqual(gV.map((g) => [g.nombre, g.lotes.map((l) => l.id)]), [['Cara con Cicatrices', [41, 40, 42]], ['Pato HC', [43]]], 'vendido: la ultima venta primero');
  assert.deepEqual([gV[0].ingreso, gV[0].ventaProm, gV[0].ultimaVenta, gV[0].todasSniper, gV[0].ganancia, Math.round(gV[0].margen * 1000) / 1000],
    [168, 42.5, '2026-10-02T03:10:00Z', false, 75, 0.806], 'vendido: lo que entro, venta c/u promedio (lo que pago el comprador: neto + comision), ultima venta y si todas las registro el Sniper');
  assert.deepEqual([gV[0].ventaMin, gV[0].ventaMax, gV[1].ventaMin, gV[1].ventaMax, gruposJs.ventaCuLote(vendidosG[1])], [41, 44, 130, 130, 41], 'si todas se vendieron igual, la fila no dice «prom.»');
  // Composicion (dona, globo y barra del encabezado C).
  const cC = gruposJs.composicionLotes(compradosG, 'comprado');
  assert.deepEqual([cC.total, cC.furnis, cC.partes.map((p) => [p.nombre, p.valor, p.indice])], [1557, 3, [['Trono', 960, 0], ['Cara con Cicatrices', 377, 1], ['Pato HC', 220, 2]]],
    'composicion de Comprado: el costo por furni, de mayor a menor');
  const muchos = [700, 600, 500, 400, 300, 200, 100, 0, -50].map((v, i) => ({ f: { id: i + 1, nombre: 'F' + (i + 1) }, r: { neto: v } }));
  const cM = gruposJs.composicionMercadillo(muchos);
  assert.deepEqual([cM.total, cM.furnis, cM.partes.length, cM.partes[4].otros, cM.partes[4].valor, cM.partes[4].nombre],
    [2800, 9, 5, 3, 600, null], 'con mas de 5 furnis: los 4 primeros y «Otros» (lo que no suma no entra en la dona, pero cuenta como furni)');
  assert.equal(Math.round(cM.partes.reduce((s, p) => s + p.porcentaje, 0) * 1e9) / 1e9, 1, 'los porcentajes suman 100%');
  assert.equal(gruposJs.composicionMercadillo(muchos.slice(0, 5)).partes.filter((p) => p.otros).length, 0, 'con 5 furnis, todos por su nombre');
  const filasMerc = [{ f: { id: 1, nombre: 'Cara con Cicatrices' }, r: comG.resumenPublicado(publicadosG) },
    { f: { id: 2, nombre: 'Pato HC' }, r: comG.resumenPublicado([pub({ id: 50, furni_id: 2, cantidad: 4, precio_compra_cr: 92, precio_lista_cr: 140 })]) }];
  const cMerc = gruposJs.composicionMercadillo(filasMerc);
  assert.deepEqual(cMerc.partes.map((p) => [p.nombre, p.valor]), [['Pato HC', 548], ['Cara con Cicatrices', 318]], 'Mercadillo: cada furni con su «Entraría total»');
  assert.equal(cMerc.total, filasMerc[0].r.neto + filasMerc[1].r.neto, 'el total del globo = la suma de los netos de las filas (tambien con un lote en lingos)');
  const cortes = gruposJs.cortesDona(cMerc.partes, ['verde', 'azul'], 0.6, 'fondo');
  assert.equal(cortes, 'verde 0% 62.68%, fondo 62.68% 63.28%, azul 63.28% 99.4%, fondo 99.4% 100%', 'cortes de la dona con un hueco fino entre porciones');
  assert.equal(gruposJs.cortesDona([{ porcentaje: 1, indice: 0 }], ['verde']), 'verde 0% 100%', 'una sola porcion: el aro entero');
  const raroG = gruposJs.composicionLotes([cmp({ id: 60, furni_id: 9, nombre: { raro: true }, classname: { x: 1 }, cantidad: 1, precio_compra_cr: 10, costo_total_cr: 10 })], 'comprado');
  assert.deepEqual([raroG.partes[0].nombre, raroG.partes[0].classname, raroG.partes[0].valor], [null, null, 10],
    'un nombre con otro formato no llega al globo (tumbaria el bloque entero; la fila del lote tiene su barrera)');
  // Los furnis abiertos, en este equipo.
  const memG = { d: {}, getItem(k) { return k in this.d ? this.d[k] : null; }, setItem(k, v) { this.d[k] = v; } };
  let abiertosG = gruposJs.alternarAbierto([], gruposJs.claveGrupo('ZBODEGA ', 'comprado', 1), true);
  abiertosG = gruposJs.alternarAbierto(abiertosG, gruposJs.claveGrupo(null, 'publicado', 2), true);
  gruposJs.guardarAbiertos(abiertosG, memG);
  assert.deepEqual(gruposJs.leerAbiertos(memG), ['zbodega|comprado|1', '(sin keko)|publicado|2'], 'se recuerdan (el keko sin distinguir mayusculas)');
  assert.deepEqual(gruposJs.alternarAbierto(abiertosG, 'zbodega|comprado|1', false), ['(sin keko)|publicado|2'], 'cerrar lo quita');
  gruposJs.guardarAbiertos(Array.from({ length: 350 }, (_, i) => 'k|comprado|' + i), memG);
  const leidosG = gruposJs.leerAbiertos(memG);
  assert.deepEqual([leidosG.length, leidosG[0], leidosG[299]], [300, 'k|comprado|50', 'k|comprado|349'], 'tope de 300: se olvidan los mas viejos');
  const rotoG = { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); } };
  assert.deepEqual(gruposJs.leerAbiertos(rotoG), [], 'sin almacenamiento: ninguno abierto');
  gruposJs.guardarAbiertos(['x'], rotoG);
  assert.deepEqual(gruposJs.leerAbiertos({ getItem: () => '{"a":1}' }), [], 'un dato raro no rompe nada');
  assert.deepEqual(gruposJs.leerAbiertos({ getItem: () => '[1,"k|vendido|3"]' }), ['k|vendido|3']);
  assert.deepEqual(gruposJs.leerAbiertos(), [], 'sin navegador (aqui, en Node): ninguno');
  ok('inventario agrupado: una fila por furni con sus totales, lotes en el orden de la base y «1º en salir»; franja de precios; composicion del encabezado (Inventario y Mercadillo, el mismo neto); furnis abiertos recordados con tope y sin romperse');

  // ── Historial de ventas (public/js/core/historial.js, v1.9.0) ──
  const hist = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'historial.js')).href);
  const comH = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'comision.js')).href);
  // Fechas en hora local (el dia de una venta con hora es el del reloj del usuario).
  const enH = (d, hh, mm = 0) => new Date(2026, 9, d, hh, mm).toISOString();
  const ahoraH = new Date(2026, 9, 3, 15, 0).getTime();                 // sabado 3 de octubre, 15:00
  const venH = (x) => ({ estado: 'vendido', cantidad: 1, moneda_venta_real: 'creditos', comision_venta: null, comision_pagada_cr: null,
    vendido_por: null, vendido_en: null, fecha_venta: null, fuente: 'manual', keko: null, numero_ltd: null, publicado_en: null, ...x });
  const comprasH = [
    // Sniper, hoy 14:10, LTD #1475: 45 de lista -> 42 netos + 3; costo 23.
    venH({ id: 1, furni_id: 10, nombre: 'Cara con Cicatrices', classname: 'clothing_r26_scarface', keko: 'Demo4.8', precio_venta_real: 42, comision_venta: 3, comision_pagada_cr: 3,
      precio_venta_cr: 42, costo_total_cr: 23, ganancia_cr: 19, vendido_por: 'sniper', vendido_en: enH(3, 14, 10), fecha_venta: '2026-10-03', numero_ltd: 1475, publicado_en: enH(3, 10, 10) }),
    // A mano desde la 1.9.0 (hoy 09:00): tradeo de 2 a 150 c/u; costo 95 c/u.
    venH({ id: 2, furni_id: 11, nombre: 'Pato HC', keko: 'Bodega Uno', cantidad: 2, precio_venta_real: 150, precio_venta_cr: 150, costo_total_cr: 190, ganancia_cr: 110,
      vendido_por: 'manual', vendido_en: enH(3, 9), fecha_venta: '2026-10-03' }),
    // A mano antes de la 1.9.0 (sin hora), hoy: tradeo de 4 lingos (200 cr a la tasa de 50).
    venH({ id: 3, furni_id: 11, nombre: 'Pato HC', keko: 'bodega uno', precio_venta_real: 4, moneda_venta_real: 'lingos', precio_venta_cr: 200, costo_total_cr: 95, ganancia_cr: 105, fecha_venta: '2026-10-03' }),
    // Sniper, ayer 23:30 (en UTC ya era el 3: fecha_venta dice 3, pero para el usuario fue el 2), con perdida.
    venH({ id: 4, furni_id: 12, nombre: 'Alas Brillantes', keko: 'Demo4.8', precio_venta_real: 15, comision_venta: 1, comision_pagada_cr: 1, precio_venta_cr: 15, costo_total_cr: 18, ganancia_cr: -3,
      vendido_por: 'sniper', vendido_en: enH(2, 23, 30), fecha_venta: '2026-10-03' }),
    // Del Excel: sin dia ni marca.
    venH({ id: 5, furni_id: 13, nombre: 'Trono HC', fuente: 'excel', precio_venta_real: 500, precio_venta_cr: 500, costo_total_cr: 400, ganancia_cr: 100 }),
    { id: 6, estado: 'comprado', furni_id: 13, nombre: 'Trono HC', cantidad: 3, costo_total_cr: 1200 },
    // A mano antes de la 1.9.0, hace 40 dias.
    venH({ id: 7, furni_id: 14, nombre: 'Dragón Hanami', keko: 'zBodega', precio_venta_real: 650, precio_venta_cr: 650, costo_total_cr: 450, ganancia_cr: 200, fecha_venta: '2026-08-24' }),
  ];
  const pendH = [{ id: 9, keko: 'Demo4.8', sprite_id: 4306, tipo: null, furni_id: null, precio: 320, numero_ltd: null, vendido_en: enH(3, 11),
    causa: 'espacio', motivo: 'Hay dos furnis con ese sprite.', catalogo: { nombre: 'Fontana Monstruo Punzante', classname: 'mnstr_waterfall', revision: 1 } }];
  const filasH = hist.filasHistorial(comprasH, pendH, []);
  const fH = (clave, lista = filasH) => lista.find((x) => x.clave === clave);
  const claves = (l) => l.map((x) => x.clave);
  assert.equal(filasH.length, 7, 'una fila por lote vendido y por venta por asignar (lo en mano no)');
  const f1 = fH('l1');
  assert.deepEqual([f1.origen, f1.registro, f1.conHora, f1.dia, f1.precio, f1.comision, f1.entro, f1.ganancia, f1.publicadoMs, f1.numero_ltd],
    ['sniper', 'sniper', true, '2026-10-03', 45, 3, 42, 19, 4 * 3600000, 1475], 'el precio c/u es lo que pago el comprador (neto + comision)');
  assert.ok(Math.abs(f1.margen - 19 / 23) < 1e-12);
  assert.equal(fH('l4').dia, '2026-10-02', 'el dia de una venta con hora es el del reloj del usuario, no el UTC');
  assert.deepEqual([fH('l2').entro, fH('l2').comision, fH('l2').registro], [300, 0, 'manual'], 'tradeo: sin comision');
  assert.deepEqual([fH('l3').precio, fH('l3').moneda, fH('l3').entro, fH('l3').conHora, fH('l3').registro, fH('l3').origen], [4, 'lingos', 200, false, 'antigua', 'manual']);
  assert.deepEqual([fH('l5').dia, fH('l5').registro, fH('l5').origen], [null, 'excel', 'manual']);
  const p9 = fH('p9');
  assert.deepEqual([p9.origen, p9.nombre, p9.precio, p9.comision, p9.entro, p9.ganancia, p9.costo, p9.dia],
    ['por_asignar', 'Fontana Monstruo Punzante', 320, comH.calcularComision(320), 320 - comH.calcularComision(320), null, null, '2026-10-03']);
  // Filtros: rango, periodo del grafico, busqueda, kekos, origen y perdida.
  const filt = (f) => claves(hist.filtrar(filasH, { ...hist.FILTROS_INICIALES, ...f }, ahoraH)).sort();
  assert.deepEqual(filt({}), ['l1', 'l2', 'l3', 'l4', 'p9'], '30 dias por defecto: sin la de hace 40 dias ni la del Excel (sin dia)');
  assert.deepEqual(filt({ rango: 'hoy' }), ['l1', 'l2', 'l3', 'p9']);
  assert.deepEqual(filt({ rango: 'todo' }), ['l1', 'l2', 'l3', 'l4', 'l5', 'l7', 'p9'], 'Todo: tambien lo sin dia');
  assert.deepEqual(filt({ rango: 'mes' }), ['l1', 'l2', 'l3', 'l4', 'p9']);
  assert.deepEqual(filt({ rango: 'propio', desde: '2026-10-02', hasta: '2026-08-01' }), ['l4', 'l7'], 'fechas al reves: se ordenan');
  assert.deepEqual(filt({ rango: 'propio', desde: '2026-10-03' }), ['l1', 'l2', 'l3', 'p9'], 'solo «desde»');
  assert.deepEqual(filt({ rango: 'todo', periodo: { desde: '2026-10-02', hasta: '2026-10-02' } }), ['l4'], 'el dia elegido en el grafico manda');
  assert.deepEqual(filt({ rango: 'todo', q: '  PATO ' }), ['l2', 'l3']);
  assert.deepEqual(filt({ rango: 'todo', q: 'dragon' }), ['l7'], 'la busqueda no distingue tildes');
  assert.deepEqual(filt({ rango: 'todo', q: 'fontana' }), ['p9']);
  assert.deepEqual(filt({ rango: 'todo', q: '#1475' }), ['l1'], 'busca por numero LTD');
  assert.deepEqual(filt({ rango: 'todo', q: 'scarface' }), ['l1'], 'y por classname');
  assert.deepEqual(filt({ rango: 'todo', kekos: ['Bodega Uno'] }), ['l2', 'l3'], 'kekos sin distinguir mayusculas');
  assert.deepEqual(filt({ rango: 'todo', kekos: [''] }), ['l5'], '«Sin keko»');
  assert.deepEqual(filt({ rango: 'todo', origen: 'sniper' }), ['l1', 'l4', 'p9'], 'Sniper incluye sus ventas por asignar');
  assert.deepEqual(filt({ rango: 'todo', origen: 'manual' }), ['l2', 'l3', 'l5', 'l7'], 'Manual: lo tuyo, lo de antes de la 1.9.0 y lo del Excel');
  assert.deepEqual(filt({ rango: 'todo', perdida: true }), ['l4']);
  // Orden y dias del libro.
  const todoH = hist.filtrar(filasH, { ...hist.FILTROS_INICIALES, rango: 'todo' }, ahoraH);
  const porFecha = hist.ordenar(todoH, 'fecha');
  assert.deepEqual(claves(porFecha), ['l1', 'p9', 'l2', 'l3', 'l4', 'l7', 'l5'], 'el dia mas reciente primero; con hora de la nueva a la vieja, luego «sin hora»; lo sin dia al final');
  assert.deepEqual(claves(hist.ordenar(todoH, 'ganancia')), ['l7', 'l2', 'l3', 'l5', 'l1', 'l4', 'p9'], 'por ganancia; las por asignar (sin ganancia) al final');
  assert.deepEqual(claves(hist.ordenar(todoH, 'entro')), ['l7', 'l5', 'p9', 'l2', 'l3', 'l1', 'l4']);
  const diasH = hist.porDia(porFecha);
  assert.deepEqual(diasH.map((d) => [d.dia, d.ventas, d.porAsignar, d.unidades, d.costo, d.entro, d.ganancia]),
    [['2026-10-03', 3, 1, 4, 308, 542, 234], ['2026-10-02', 1, 0, 1, 18, 15, -3], ['2026-08-24', 1, 0, 1, 450, 650, 200], [null, 1, 0, 1, 400, 500, 100]], 'los subtotales del dia, sin las por asignar');
  for (const d of diasH) assert.equal(d.entro - d.costo, d.ganancia, 'cada dia cuadra: Entró total − Costo total = Ganancia (' + d.dia + ')');
  // Lo que es por unidad, siempre en creditos: un tradeo en lingos, convertido.
  assert.deepEqual(['l1', 'l2', 'l3', 'p9'].map((k) => [hist.costoCu(fH(k)), hist.ventaCu(fH(k))]), [[23, 45], [95, 150], [95, 200], [null, 320]]);
  // Metricas: las por asignar se cuentan aparte, sin dinero; mejor furni = la suma de sus ventas.
  const mH = hist.metricas(todoH);
  assert.deepEqual([mH.ventas, mH.unidades, mH.furnis, mH.entro, mH.comision, mH.costo, mH.ganancia, mH.porAsignar, mH.sniper, mH.manual],
    [6, 7, 5, 1707, 4, 1176, 531, 1, { ventas: 2, ganancia: 16 }, { ventas: 4, ganancia: 515 }]);
  assert.equal(mH.entro - mH.costo, mH.ganancia, 'entro - costo = ganancia');
  assert.ok(Math.abs(mH.margen - 531 / 1176) < 1e-12);
  assert.deepEqual([mH.mejor.nombre, mH.mejor.ganancia, mH.mejor.ventas, mH.mejor.unidades], ['Pato HC', 215, 2, 3], 'Pato HC (110 + 105) gana a Dragón Hanami (200)');
  assert.deepEqual(hist.metricas([]), { ventas: 0, unidades: 0, furnis: 0, entro: 0, comision: 0, costo: 0, ganancia: 0, margen: null,
    sniper: { ventas: 0, ganancia: 0 }, manual: { ventas: 0, ganancia: 0 }, mejor: null, porAsignar: 0 });
  assert.deepEqual(hist.kekosDe(filasH).map((k) => [k.clave, k.nombre, k.ventas]),
    [['demo4.8', 'Demo4.8', 3], ['bodega uno', 'Bodega Uno', 2], ['zbodega', 'zBodega', 1], ['', null, 1]], 'el menu de kekos: de mas a menos ventas, «Sin keko» al final');
  // El grafico: un punto por dia; por semana (de lunes) o por mes en rangos largos.
  const s7 = hist.serieDiaria(hist.filtrar(filasH, { ...hist.FILTROS_INICIALES, rango: '7' }, ahoraH), { rango: '7' }, ahoraH);
  assert.deepEqual([s7.por, s7.puntos.length, s7.desde, s7.hasta, s7.total], ['dia', 7, '2026-09-27', '2026-10-03', { ventas: 4, ganancia: 231, porAsignar: 1, sinDia: 0 }]);
  const hoyP = s7.puntos[6];
  assert.deepEqual([hoyP.clave, hoyP.desde, hoyP.hasta, hoyP.ventas, hoyP.porAsignar, hoyP.sniper, hoyP.manual, hoyP.ganancia, hoyP.entro], ['2026-10-03', '2026-10-03', '2026-10-03', 3, 1, 19, 215, 234, 542]);
  assert.deepEqual([s7.puntos[5].sniper, s7.puntos[0].ventas], [-3, 0], 'el dia con perdida y los dias sin ventas');
  const sTodo = hist.serieDiaria(todoH, { rango: 'todo' }, ahoraH);
  assert.deepEqual([sTodo.por, sTodo.desde, sTodo.puntos.length, sTodo.total.ganancia, sTodo.total.sinDia], ['dia', '2026-08-24', 41, 431, 1], 'Todo: desde la primera venta con dia (la del Excel no entra al grafico, y se cuenta aparte)');
  const viejaH = (id, dia, g) => ({ ...fH('l7'), clave: 'l' + id, id, dia, momento: new Date(dia + 'T12:00:00').getTime(), ganancia: g });
  const sSem = hist.serieDiaria([...todoH, viejaH(20, '2026-04-15', 7)], { rango: 'todo' }, ahoraH);
  assert.equal(sSem.por, 'semana');
  assert.ok(sSem.puntos.every((p) => new Date(p.clave + 'T12:00:00').getDay() === 1), 'las semanas empiezan en lunes');
  assert.deepEqual([sSem.puntos[0].desde, sSem.puntos[sSem.puntos.length - 1].hasta, sSem.total.ganancia], ['2026-04-15', '2026-10-03', 438], 'el primer y el ultimo punto se recortan al rango');
  assert.equal(sSem.puntos.reduce((s, p) => s + p.ganancia, 0), 438);
  assert.deepEqual(claves(hist.filtrar([viejaH(30, '2026-09-04', 1), viejaH(31, '2026-09-03', 1)], hist.FILTROS_INICIALES, ahoraH)), ['l30'], '«30 dias» = hoy y los 29 anteriores');
  const sMes = hist.serieDiaria([...todoH, viejaH(21, '2024-06-20', 1)], { rango: 'todo' }, ahoraH);
  assert.deepEqual([sMes.por, sMes.puntos[0].clave, sMes.puntos[0].desde, sMes.puntos.length], ['mes', '2024-06-01', '2024-06-20', 29], 'mas de 62 semanas: por mes');
  assert.equal(hist.serieDiaria([], { rango: 'todo' }, ahoraH).puntos.length, 1, 'sin ventas: solo hoy');
  assert.deepEqual([hist.sumarDias('2026-10-01', -1), hist.sumarDias('2026-12-31', 1), hist.hoyDe(ahoraH)], ['2026-09-30', '2027-01-01', '2026-10-03']);
  // CSV para Excel.
  const csvH = hist.csv(hist.ordenar(hist.filtrar(filasH, { ...hist.FILTROS_INICIALES, rango: 'hoy' }, ahoraH), 'fecha'));
  const lineasCsv = csvH.split('\r\n');
  assert.ok(csvH.startsWith('﻿') && csvH.endsWith('\r\n'), 'BOM y fin de linea de Windows');
  assert.equal(lineasCsv[0], '﻿Fecha venta;Hora;Furni;LTD;Keko;Cant.;Costo c/u;Costo total;Venta c/u;Entró total;Ganancia;% ROI;Vendido por;Comisión;Lingos c/u;Registrada por;Lote');
  assert.equal(lineasCsv[1], '2026-10-03;14:10;Cara con Cicatrices;1475;Demo4.8;1;23;23;45;42;19;82,61%;Sniper;3;;El Sniper;1');
  assert.equal(lineasCsv[2], '2026-10-03;11:00;Fontana Monstruo Punzante;;Demo4.8;1;;;320;313;;;Por asignar;7;;El Sniper;', 'la por asignar: sin costo, ganancia ni lote');
  assert.equal(lineasCsv[3], '2026-10-03;09:00;Pato HC;;Bodega Uno;2;95;190;150;300;110;57,89%;Manual;0;;Tú;2', 'varias unidades: lo c/u y lo total');
  assert.equal(lineasCsv[4], '2026-10-03;;Pato HC;;bodega uno;1;95;95;200;200;105;110,53%;Manual;0;4;Tú (antes de la 1.9.0);3', 'sin hora; en lingos: los creditos en su columna y los lingos en la suya');
  assert.ok(lineasCsv.slice(0, -1).every((l) => l.split(';').length === hist.COLUMNAS_CSV.length), 'cada fila, con todas sus columnas');
  const raroH = hist.csv([{ ...f1, nombre: 'Sofá "Rey"; edición', keko: '=HYPERLINK("x")', costo: 22.5, ganancia: -0.5, margen: null, entro: 22 }]).split('\r\n')[1];
  assert.equal(raroH.split(';')[2] + ';' + raroH.split(';')[3], '"Sofá ""Rey""; edición"', 'comillas y «;» dentro de un texto');
  assert.ok(raroH.includes(`;"'=HYPERLINK(""x"")";`), 'un keko que empieza con = no se ejecuta como formula');
  assert.ok(raroH.includes(';22,5;22,5;45;22;-0,5;;'), 'coma decimal y negativos como numero');
  assert.equal(hist.nombreCsv(ahoraH), 'historial-ventas-2026-10-03.csv');
  // Los textos del libro y los chips de los filtros activos.
  assert.deepEqual([hist.tituloDia('2026-10-03', ahoraH), hist.tituloDia('2026-10-02', ahoraH), hist.tituloDia('2026-10-01', ahoraH), hist.tituloDia('2025-12-31', ahoraH), hist.tituloDia('2025-10-31', ahoraH), hist.tituloDia(null, ahoraH)],
    ['Hoy · sábado 3 de oct', 'Ayer · viernes 2 de oct', 'Jueves 1 de oct', 'Miércoles 31 de dic', 'Viernes 31 de oct de 2025', 'Sin fecha']);
  assert.deepEqual([hist.diaCorto('2026-09-28', ahoraH), hist.diaCorto('2025-09-28', ahoraH)], ['28 sept', '28 sept 2025']);
  // El año, solo si hace mas de 11 meses: en enero, las fechas de noviembre no lo llevan (y caben en su columna).
  const eneroH = new Date(2027, 0, 2, 10, 0).getTime();
  assert.deepEqual(['2027-01-01', '2026-11-28', '2026-02-02', '2026-02-01', '2026-01-02', '2025-12-31', '2027-01-20', '2028-01-01'].map((d) => hist.diaCorto(d, eneroH)),
    ['1 ene', '28 nov', '2 feb', '1 feb 2026', '2 ene 2026', '31 dic 2025', '20 ene', '1 ene 2028'], 'el corte son 11 meses justos; una fecha de otro año mas adelante tambien lo lleva');
  assert.deepEqual([hist.tituloDia('2026-12-31', eneroH), hist.tituloDia('2025-12-31', eneroH)], ['Jueves 31 de dic', 'Miércoles 31 de dic de 2025'], 'el encabezado del dia, con la misma regla');
  assert.equal(hist.diaYHora(new Date(2026, 10, 28, 14, 5).getTime(), eneroH), '28 nov 14:05');
  assert.deepEqual([30000, 25 * 60000, 5 * 3600000, 47 * 3600000, 3 * 86400000, 30 * 3600000].map(hist.duracion), ['1 min', '25 min', '5 h', '47 h', '3 días', '30 h']);
  assert.deepEqual([hist.duracion(null), hist.duracion(-5)], ['', '']);
  // «Limpiar»: solo sale si hay algo que limpiar, y deja el rango y el orden.
  const conTodoH = { ...hist.FILTROS_INICIALES, periodo: { desde: '2026-10-02', hasta: '2026-10-02' }, q: ' pato ', kekos: ['bodega uno', ''], origen: 'sniper', perdida: true };
  assert.deepEqual([{ q: ' pato ' }, { q: '  ' }, { kekos: [''] }, { origen: 'manual' }, { perdida: true }, { rango: 'hoy', orden: 'entro' }, { periodo: conTodoH.periodo }].map((f) => hist.hayFiltros({ ...hist.FILTROS_INICIALES, ...f })),
    [true, false, true, true, true, false, false], 'el rango y el dia del grafico no cuentan: se ven y se quitan en su sitio');
  assert.equal(hist.hayFiltros(null), false);
  assert.deepEqual(hist.limpiarFiltros({ ...conTodoH, rango: '7', orden: 'ganancia' }), { ...hist.FILTROS_INICIALES, rango: '7', orden: 'ganancia' }, '«Limpiar» deja el rango y el orden');

  // El pulido del 30-12-2026. Al pasar por una barra, la franja habla solo de sus ventas: lo mismo que mide la barra.
  for (const serieH of [s7, sTodo]) {
    for (const p of serieH.puntos) {
      const mp = hist.metricas(hist.filasDePunto(todoH, p));
      assert.deepEqual([mp.ventas, mp.ganancia, mp.entro, mp.porAsignar, mp.sniper.ganancia, mp.manual.ganancia], [p.ventas, p.ganancia, p.entro, p.porAsignar, p.sniper, p.manual], 'la franja y la barra del ' + p.clave);
    }
  }
  assert.deepEqual(claves(hist.filasDePunto(todoH, { desde: '2026-08-24', hasta: '2026-10-02' })), ['l4', 'l7'], 'una semana o un mes; lo sin dia (Excel), nunca');
  assert.deepEqual([1, 2, 7, 14, 22, 30, 31].map(hist.marcasEje), [[0], [0, 1], [0, 2, 4, 6], [0, 3, 6, 9, 12], [0, 4, 8, 12, 16, 21], [0, 5, 10, 15, 20, 25, 29], [0, 6, 12, 18, 24, 30]], 'las fechas bajo las barras: la primera siempre y, si dos quedarian pegadas al final, la ultima');
  for (let n = 1; n <= 70; n++) { const ms = hist.marcasEje(n); assert.ok(ms.length <= 7 && ms.every((x, i) => x < n && (i === 0 ? x === 0 : x > ms[i - 1])), 'marcas de ' + n); }
  // La nota de la fila, solo si es rara; el detalle, lo que la fila no dice.
  assert.deepEqual(['l1', 'l2', 'l3', 'l5', 'p9'].map((c) => hist.notaVenta(fH(c))), [null, 'Tradeo o venta directa', 'Tradeo · 4 L por unidad', 'Tradeo o venta directa', 'Sin lote todavía']);
  const detH = (x, sn, ocultas) => hist.detalleVenta(x, sn, ocultas).map((d) => [d.titulo, d.cr === undefined ? d.texto : d.cr, d.nota || null]);
  assert.deepEqual(detH(f1, 'Sniper-demo3'), [['Comisión', 3, null], ['Tardó en venderse', '4 h', null], ['Lote', 'Nº 1', null], ['La registró', 'El Sniper', 'Sniper-demo3']], 'el costo ya esta en la fila');
  const ocuH = { cu: true, venta: true };
  assert.deepEqual([detH(f1, null, ocuH).slice(0, 2), detH(fH('l2'), null, ocuH).slice(0, 3)], [[['Venta c/u', 45, null], ['Comisión', 3, null]], [['Costo c/u', 95, null], ['Venta c/u', 150, null], ['Comisión', 'Sin comisión', null]]],
    'con poco ancho, el detalle dice las columnas que salieron; de una sola unidad el costo c/u es el total: no se repite');
  assert.deepEqual(hist.detalleVenta(fH('p9'), null, ocuH).filter((d) => d.clave === 'cu'), [], 'sin costo no hay costo c/u');
  assert.deepEqual(detH(fH('l2')), [['Comisión', 'Sin comisión', null], ['Lote', 'Nº 2', null], ['La registró', 'Tú', null]], 'un tradeo: sin comision y sin «Tardó en venderse» (nunca estuvo publicado)');
  assert.deepEqual(detH({ ...f1, cantidad: 3, costo: 70, comision: 9, publicadoMs: null, origen_id: 8 }).slice(0, 3),
    [['Comisión', 9, '3 c/u'], ['Tardó en venderse', 'No se sabe', null], ['Lote', 'Nº 1', 'del Nº 8']], 'varias unidades; publicada pero sin la hora de la venta; dividida de otro lote');
  assert.deepEqual([detH(fH('l3')).at(-1), detH(fH('l5')).at(-1)], [['La registró', 'Tú', 'antes de la 1.9.0'], ['La registró', 'El Excel', null]]);
  // Los filtros se recuerdan en este equipo (no la busqueda ni el dia del grafico).
  const memH = { datos: {}, getItem(k) { return this.datos[k] ?? null; }, setItem(k, v) { this.datos[k] = v; } };
  assert.deepEqual(hist.leerFiltros(memH), hist.FILTROS_INICIALES, 'la primera vez: 30 dias, todos los kekos, todas');
  hist.guardarFiltros({ ...hist.FILTROS_INICIALES, q: 'pato', periodo: { desde: '2026-10-02', hasta: '2026-10-02' }, rango: 'propio', desde: '2026-09-01', hasta: '2026-09-30',
    kekos: ['Bodega Uno', ''], origen: 'manual', perdida: true, orden: 'ganancia' }, memH);
  assert.deepEqual(hist.leerFiltros(memH), { ...hist.FILTROS_INICIALES, rango: 'propio', desde: '2026-09-01', hasta: '2026-09-30', kekos: ['bodega uno', ''], origen: 'manual', perdida: true, orden: 'ganancia' });
  assert.deepEqual(hist.leerFiltros({ getItem: () => '{"rango":"siempre","desde":"ayer","kekos":[3,"A","a"],"origen":"x","perdida":"si","orden":"precio"}' }),
    { ...hist.FILTROS_INICIALES, kekos: ['a'] }, 'lo raro se descarta y lo bueno se salva');
  assert.deepEqual(hist.leerFiltros(rotoG), hist.FILTROS_INICIALES, 'sin almacenamiento: los de siempre');
  hist.guardarFiltros(hist.FILTROS_INICIALES, rotoG);
  assert.deepEqual(hist.leerFiltros({ getItem: () => '[1,2]' }), hist.FILTROS_INICIALES);
  ok('historial de ventas: una fila por venta (lo que pago el comprador, lo que entro y la ganancia de la base; el dia del reloj del usuario; quien la registro); filtros por fechas, dia del grafico, texto sin tildes, keko, origen y perdida, con «Limpiar»; la franja y cada barra dicen lo mismo; la nota de lo raro y el detalle con solo lo que la fila no dice; orden y subtotales por dia, que cuadran; el año solo en lo de hace mas de 11 meses; metricas sin las por asignar; grafico por dia, semana o mes; CSV para Excel con las columnas de la tabla; filtros recordados');

  // ── El Resumen nuevo (public/js/core/tablero.js, v2.0.0): la logica pura ──
  const tab = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'tablero.js')).href);
  const { calcularResumen } = require('../backend/core/calculos');
  const ahoraT = new Date(2026, 9, 9, 15, 0).getTime();                 // viernes 9 de octubre, 15:00
  const enT = (mes, d, hh, mm = 0) => new Date(2026, mes, d, hh, mm).toISOString();
  const haceT = (ms) => new Date(ahoraT - ms).toISOString();
  const HT = 3600000, DT = 24 * HT;
  const loteT = (x) => ({ origen_id: null, numero_ltd: null, pendiente: false, comision_cr: null, comision_pagada_cr: null, ganancia_cr: null, publicado_por: null, ...x });
  const venT = (x) => loteT({ estado: 'vendido', cantidad: 1, comision_cr: 0, moneda_venta_real: 'creditos', comision_venta: null, vendido_por: 'sniper', fuente: 'sniper', ...x,
    precio_venta_cr: (x.costo_total_cr + x.ganancia_cr) / (x.cantidad || 1) });
  const comprasT = [
    loteT({ id: 1, estado: 'comprado', pendiente: true, keko: 'Sol_Demo', furni_id: 10, nombre: 'Patito de Fuego Plateado', cantidad: 4, costo_total_cr: 472, fecha_compra: '2026-10-09' }),
    loteT({ id: 2, estado: 'comprado', keko: 'Sol_Demo', furni_id: 11, nombre: 'Alas Brillantes', cantidad: 3, costo_total_cr: 300, fecha_compra: '2026-09-25' }),   // 14 dias: dormido
    loteT({ id: 3, estado: 'comprado', keko: 'zBodega', furni_id: 12, nombre: 'Araña Venenosa en la Cabeza', cantidad: 2, costo_total_cr: 100, fecha_compra: '2026-09-26' }),   // 13: no
    loteT({ id: 4, estado: 'comprado', keko: null, furni_id: 13, nombre: 'Caja de música victoriana', cantidad: 1, costo_total_cr: 50, fecha_compra: '2026-09-01' }),   // 38: viejo
    loteT({ id: 5, estado: 'comprado', keko: 'Demo4.8', furni_id: 14, nombre: 'Dragón Bebé', cantidad: 5, costo_total_cr: 200, fecha_compra: null }),   // sin fecha: no
    loteT({ id: 6, estado: 'publicado', keko: 'Sol_Demo', furni_id: 20, nombre: 'Corona de Oro de 24 kt', numero_ltd: 45, cantidad: 1, costo_total_cr: 900, ganancia_cr: 957, comision_cr: 43,
      publicado_en: haceT(2 * DT), publicado_por: 'sniper', fecha_compra: '2026-10-05' }),
    loteT({ id: 7, estado: 'publicado', keko: '-DemoNoche', furni_id: 21, nombre: 'Dragón Fiel', cantidad: 2, costo_total_cr: 190, ganancia_cr: -10, comision_cr: 2,
      publicado_en: haceT(8 * DT), publicado_por: 'sniper', fecha_compra: '2026-09-30' }),   // caducada y con perdida
    loteT({ id: 8, estado: 'publicado', keko: '-DemoNoche', furni_id: 22, nombre: 'Lámpara Dragón Oro Rosa', cantidad: 1, costo_total_cr: 340, ganancia_cr: 120, comision_cr: 10,
      publicado_en: haceT(167 * HT), publicado_por: 'sniper', fecha_compra: '2026-10-01' }),   // caduca en 1 h
    loteT({ id: 9, estado: 'publicado', keko: 'zBodega', furni_id: 23, nombre: 'Dragón Helado', cantidad: 1, costo_total_cr: 180, ganancia_cr: 70, comision_cr: 7,
      publicado_en: haceT(9 * DT), publicado_por: 'manual', fecha_compra: '2026-09-28' }),   // tuya: la app no la sigue
    venT({ id: 10, keko: 'Sol_Demo', furni_id: 11, nombre: 'Alas Brillantes', costo_total_cr: 38, ganancia_cr: 22, comision_pagada_cr: 2, comision_venta: 2, vendido_en: enT(9, 9, 10), fecha_venta: '2026-10-09' }),
    venT({ id: 11, keko: 'zBodega', furni_id: 30, nombre: 'Pato HC', cantidad: 2, costo_total_cr: 190, ganancia_cr: 110, vendido_por: 'manual', fuente: 'manual', vendido_en: enT(9, 5, 12), fecha_venta: '2026-10-05' }),
    venT({ id: 12, keko: 'Sol_Demo', furni_id: 11, nombre: 'Alas Brillantes', costo_total_cr: 60, ganancia_cr: 40, comision_pagada_cr: 3, comision_venta: 3, vendido_en: enT(9, 1, 20), fecha_venta: '2026-10-02' }),
    venT({ id: 13, keko: 'Demo4.8', furni_id: 14, nombre: 'Dragón Bebé', costo_total_cr: 45, ganancia_cr: 15, comision_pagada_cr: 1, comision_venta: 1, vendido_en: enT(8, 20, 8), fecha_venta: '2026-09-20' }),
    venT({ id: 14, keko: 'zBodega', furni_id: 30, nombre: 'Pato HC', costo_total_cr: 95, ganancia_cr: 50, vendido_por: 'manual', fuente: 'manual', vendido_en: null, fecha_venta: '2026-09-05' }),
    venT({ id: 15, keko: 'Sol_Demo', furni_id: 11, nombre: 'Alas Brillantes', costo_total_cr: 38, ganancia_cr: -5, comision_pagada_cr: 1, comision_venta: 1, vendido_en: enT(9, 2, 23, 30), fecha_venta: '2026-10-03' }),
    venT({ id: 16, keko: null, furni_id: 31, nombre: 'Trono HC', costo_total_cr: 400, ganancia_cr: 100, vendido_por: null, fuente: 'excel', vendido_en: null, fecha_venta: null }),
  ];
  const filasT = hist.filasHistorial(comprasT, [], []);
  const kekosT = [{ id: 1, nombre: 'zBodega', origen: 'manual', desde: '2026-08-01T00:00:00Z' }, { nombre: 'Sol_Demo', origen: 'sniper', desde: '2026-09-01T00:00:00Z' },
    { nombre: '-DemoNoche', origen: 'sniper', desde: '2026-09-02T00:00:00Z' }, { nombre: 'Demo4.8', origen: 'sniper', desde: '2026-09-03T00:00:00Z' }];
  const audT = { pendientes: 3, kekos: [{ keko: 'Sol_Demo', recibido_en: haceT(2 * 60000), pendientes: 3 }, { keko: 'Demo4.8', recibido_en: haceT(3 * 60000), pendientes: 0 }] };
  const paT = { disponible: true, ventas: [{ id: 90, keko: '-DemoNoche', precio: 320 }] };
  const fzT = { disponible: true, unidades: 2, fantasmas: [{ keko: 'Sol_Demo', unidades: 2, lotes_fantasma: [77] }] };
  const casiT = (a, b, que) => assert.ok(Math.abs(Number(a) - Number(b)) < 1e-9, `${que} (${a} vs ${b})`);

  // La cifra doble: creditos («c») enteros con punto de miles; L con dos decimales; sin iconos y siempre «L».
  assert.deepEqual(tab.cifraDoble(11389, { tasa: 50 }), { principal: { texto: '11.389', unidad: 'c' }, secundaria: { texto: '227,78', unidad: 'L' }, tono: null, titulo: '11.389 c = 227,78 L (1 L = 50 c)' });
  assert.deepEqual(tab.cifraDoble(11389, { tasa: 50, moneda: 'L' }).principal, { texto: '227,78', unidad: 'L' }, 'el interruptor pone los L grandes');
  assert.deepEqual([tab.cifraDoble(3576, { signo: true }).principal.texto, tab.cifraDoble(3576, { signo: true }).secundaria.texto, tab.cifraDoble(3576, { signo: true }).tono], ['+3.576', '+71,52', 'pos']);
  assert.deepEqual([tab.cifraDoble(-10, { signo: true }).principal.texto, tab.cifraDoble(-10, { signo: true }).secundaria.texto, tab.cifraDoble(-10, { signo: true }).tono], ['−10', '−0,20', 'neg']);
  assert.deepEqual([tab.cifraDoble(0, { cero: true }), tab.cifraDoble(0.4, { signo: true }).principal.texto, tab.cifraDoble(0.4, { signo: true }).tono], [null, '0', null], 'cero: guion; casi cero, sin signo');
  assert.deepEqual([tab.cifraDoble(120, { tasa: 60 }).secundaria.texto, tab.cifraDoble(120, { tasa: 60 }).titulo], ['2,00', '120 c = 2,00 L (1 L = 60 c)'], 'con otra tasa');
  assert.equal(tab.cifraDoble(1234567.6).principal.texto, '1.234.568');

  // Lo de ahora: igual que el Resumen viejo (calculos.js) con los mismos lotes.
  const viejoT = calcularResumen({ compras: comprasT, furnis: [], tasa: 50 });
  const capT = tab.capital(comprasT), pcT = tab.porCobrar(comprasT);
  assert.deepEqual([capT.revisar.unidades, capT.revisar.costo, capT.mano.unidades, capT.mano.costo, capT.publicado.unidades, capT.publicado.costo, capT.total.costo],
    [4, 472, 11, 650, 5, 1610, 2732], 'capital en juego: por revisar + en mano + publicado');
  assert.deepEqual([capT.revisar.costo, capT.mano.costo, capT.mano.lotes], [viejoT.por_revisar.costo_cr, viejoT.en_mano.costo_cr, viejoT.en_mano.lotes]);
  assert.deepEqual([pcT.costo, pcT.ganancia, pcT.comision, pcT.entraria, pcT.unidades], [viejoT.publicado.costo_cr, viejoT.publicado.ganancia_cr, viejoT.publicado.comision_cr, viejoT.publicado.retorno_cr, viejoT.publicado.unidades],
    'ganancia por cobrar = la ganancia esperada del Resumen viejo');
  casiT(pcT.margen, viejoT.publicado.margen, 'el margen de lo publicado');
  assert.deepEqual([pcT.ganancia, pcT.comision], [1137, 64]);

  // Lo realizado: las filas del Historial, por periodo, con el anterior para comparar.
  const realT = (p, k) => tab.realizado(filasT, p, k, ahoraT);
  assert.deepEqual(['7', '30', 'mes', 'todo'].map((p) => realT(p).ganancia), [132, 182, 167, 332], 'la ganancia de cada periodo (el dia local: la venta del 2 a las 23:30 es del 2)');
  assert.deepEqual(['7', '30', 'mes', 'todo'].map((p) => realT(p).anterior && realT(p).anterior.ganancia), [35, 50, 50, null], 'y la del periodo anterior («Todo» no tiene)');
  assert.deepEqual([tab.periodoAnterior('7', ahoraT), tab.periodoAnterior('30', ahoraT), tab.periodoAnterior('mes', ahoraT)],
    [{ desde: '2026-09-26', hasta: '2026-10-02' }, { desde: '2026-08-11', hasta: '2026-09-09' }, { desde: '2026-09-01', hasta: '2026-09-09' }]);
  assert.deepEqual([tab.periodoAnterior('mes', new Date(2026, 2, 31, 12).getTime()), tab.periodoAnterior('mes', new Date(2026, 0, 15, 12).getTime())],
    [{ desde: '2026-02-01', hasta: '2026-02-28' }, { desde: '2025-12-01', hasta: '2025-12-15' }], '«Este mes» contra los mismos dias del mes anterior (sin pasarse de su ultimo dia; en enero, diciembre)');
  const todoT = realT('todo');
  assert.deepEqual([todoT.entro, todoT.ganancia, todoT.costo, todoT.comision, todoT.unidades, todoT.ventas],
    [viejoT.vendido.retorno_cr, viejoT.vendido.ganancia_cr, viejoT.vendido.costo_cr, viejoT.vendido.comision_cr, viejoT.vendido.unidades, viejoT.vendido.lotes], '«Todo» = las ventas del Resumen viejo (con lo del Excel)');
  assert.deepEqual([realT('30', 'sol_demo').ganancia, realT('30', 'zbodega').ganancia, realT('todo', '').ganancia], [57, 110, 100], 'por keko; «» es «Sin keko», no «todos»');
  assert.equal(realT('raro').ganancia, 182, 'un periodo desconocido es el de siempre (30 dias)');
  const varT = (a, b) => tab.variacion({ ganancia: a }, b === undefined ? null : { ganancia: b });
  assert.deepEqual([varT(10), varT(0, 0), varT(10, 0), varT(-5, 0), varT(100, 100), varT(50, 100), varT(10, -20)],
    [null, null, { tipo: 'nuevo', valor: null }, { tipo: 'baja', valor: null }, { tipo: 'igual', valor: 0 }, { tipo: 'baja', valor: -0.5 }, { tipo: 'sube', valor: 1.5 }]);
  assert.deepEqual([tab.textoPeriodo('30', ahoraT).comparado, tab.textoPeriodo('mes', ahoraT).titulo, tab.textoPeriodo('mes', ahoraT).comparado, tab.textoPeriodo('todo', ahoraT).comparado],
    ['vs. los 30 días anteriores', 'Este mes (octubre)', 'vs. del 1 al 9 de septiembre', null]);
  const serieT = tab.serieRendimiento(filasT, '30', 'todos', ahoraT);
  assert.deepEqual([serieT.por, serieT.puntos.length, serieT.total.ganancia], ['dia', 30, 182], 'el grafico: un punto por dia y la misma ganancia');

  // Capital dormido: 14 dias o mas en mano (sin lo por revisar ni lo sin fecha), en ambar desde 30.
  const dorT = tab.dormido(comprasT, ahoraT);
  assert.deepEqual(dorT.lotes.map((x) => [x.lote.id, x.dias, x.viejo]), [[4, 38, true], [2, 14, false]]);
  assert.deepEqual([dorT.costo, dorT.unidades, tab.diasEnMano({ fecha_compra: '2026-10-09' }, ahoraT), tab.diasEnMano({ fecha_compra: null }, ahoraT)], [350, 4, 0, null]);
  assert.deepEqual(tab.dormido([loteT({ id: 99, estado: 'comprado', pendiente: true, cantidad: 1, costo_total_cr: 10, fecha_compra: '2026-09-01' })], ahoraT).lotes, [], 'lo por revisar no esta dormido, aunque sea viejo');

  // Necesita tu atencion: una sola bandeja, por prioridad, y el filtro de keko.
  const fuentesT = { compras: comprasT, porAsignar: paT, auditoria: audT, fantasmas: fzT };
  const atT = (k) => tab.atencion(fuentesT, k, ahoraT);
  assert.deepEqual(atT('todos').map((a) => [a.tipo, a.n]),
    [['perdida', 1], ['por_asignar', 1], ['por_revisar', 4], ['fantasmas', 2], ['auditoria', 3], ['caducadas', 2], ['caducan_hoy', 1]]);
  const porT = Object.fromEntries(atT('todos').map((a) => [a.tipo, a]));
  assert.deepEqual([porT.perdida.titulo, porT.perdida.detalle, porT.perdida.dinero, porT.perdida.destino], ['1 furni publicado deja pérdida', 'Dragón Fiel: su precio no cubre lo que costó', -10, { vista: 'mercadillo' }]);
  assert.deepEqual([porT.por_revisar.dinero, porT.auditoria.detalle, porT.auditoria.destino, porT.caducan_hoy.detalle], [472, 'Sol_Demo', { vista: 'auditoria', keko: 'Sol_Demo' }, 'Lámpara Dragón Oro Rosa en 1 h'],
    'la Auditoria de un solo keko abre ese keko');
  assert.deepEqual(atT('todos').map((a) => a.kekos), [['-DemoNoche'], ['-DemoNoche'], ['Sol_Demo'], ['Sol_Demo'], ['Sol_Demo'], ['-DemoNoche'], ['-DemoNoche']], 'cada aviso dice de que kekos es');
  assert.deepEqual([atT('zbodega'), atT('-demonoche').map((a) => a.tipo), atT('sol_demo').map((a) => a.tipo)],
    [[], ['perdida', 'por_asignar', 'caducadas', 'caducan_hoy'], ['por_revisar', 'fantasmas', 'auditoria']], 'cada keko ve solo lo suyo');
  assert.deepEqual(atT('-demonoche')[0].destino, { vista: 'mercadillo', keko: '-demonoche' });
  assert.deepEqual(tab.atencion({ compras: [loteT({ id: 98, estado: 'publicado', keko: 'X', furni_id: 1, nombre: 'Trono HC', cantidad: 1, costo_total_cr: 10, ganancia_cr: 5, comision_cr: 1, publicado_por: 'sniper', publicado_en: haceT(130 * HT) })] }, 'todos', ahoraT), [], 'una oferta que caduca en 38 h no «caduca hoy»');
  assert.deepEqual(tab.atencion({ compras: [], porAsignar: { disponible: false }, auditoria: null, fantasmas: { disponible: false, unidades: 9 } }, 'todos', ahoraT), [], 'sin las migraciones (o sin datos): nada');
  assert.deepEqual(tab.perdidas(comprasT).map((g) => [g.furni_id, g.valor]), [[21, -10]]);

  // Por keko: en el orden de la app; la suma de las filas es el total.
  const pkT = tab.porKeko(comprasT, filasT, kekosT, audT, '30', ahoraT);
  assert.deepEqual(pkT.map((k) => [k.clave, k.origen]), [['zbodega', 'manual'], ['sol_demo', 'sniper'], ['-demonoche', 'sniper'], ['demo4.8', 'sniper'], ['', 'sin']]);
  casiT(pkT.reduce((s, k) => s + k.capital, 0), capT.total.costo, 'la suma del capital de los kekos');
  casiT(pkT.reduce((s, k) => s + k.porCobrar, 0), pcT.ganancia, 'la suma de lo por cobrar');
  casiT(pkT.reduce((s, k) => s + k.realizada, 0), realT('30').ganancia, 'la suma de lo realizado');
  casiT(pkT.reduce((s, k) => s + k.parte, 0), 1, 'las partes suman el 100 %');
  assert.deepEqual([pkT[1].inventario_en, pkT[0].inventario_en, pkT[4].capital], [audT.kekos[0].recibido_en, null, 50]);

  // Destacados.
  assert.deepEqual(tab.masPorCobrar(comprasT).map((g) => [g.furni_id, g.valor, g.ltds]), [[20, 957, [45]], [22, 120, []], [23, 70, []], [21, -10, []]]);
  assert.deepEqual(tab.masVendidos(realT('30').filas).map((g) => [g.furni_id, g.unidades, g.valor]), [[11, 3, 57], [30, 2, 110], [14, 1, 15]], 'por unidades vendidas en el periodo');
  assert.deepEqual(tab.mejoresFurnis(realT('30').filas).map((g) => [g.furni_id, g.valor, g.ventas, g.unidades]), [[30, 110, 1, 2], [11, 57, 3, 3], [14, 15, 1, 1]], 'por la ganancia realizada: no es la misma lista que «Más vendidos»');
  const ventaM = (furni_id, nombre, ganancia, cantidad = 1, keko = 'zBodega') => ({ tipo: 'lote', furni_id, nombre, classname: null, revision: null, cantidad, keko, ganancia });
  const filasM = [ventaM(1, 'Trono', 40), ventaM(1, 'Trono', 20, 2, 'Sol_Demo'), ventaM(2, 'Alas', 60), ventaM(3, 'Pato', 60), ventaM(4, 'Rana', -5, 9), ventaM(5, 'Sofá', 0), { ...ventaM(6, 'Reloj', null), tipo: 'por_asignar' }];
  assert.deepEqual(tab.mejoresFurnis(filasM).map((g) => [g.nombre, g.valor, g.ventas, g.unidades, g.kekos]), [['Trono', 60, 2, 3, ['zBodega', 'Sol_Demo']], ['Alas', 60, 1, 1, ['zBodega']], ['Pato', 60, 1, 1, ['zBodega']]],
    'empate: el de mas ventas y luego el nombre; sin los que perdieron o quedaron en cero, ni las por asignar');
  assert.equal(tab.masVendidos(filasM)[0].nombre, 'Rana', 'lo mas vendido puede haber perdido: ahi manda cuantas salen');
  for (const p of tab.PERIODOS) for (const k of ['todos', 'sol_demo', 'zbodega', '']) {
    const r = tab.realizado(filasT, p, k, ahoraT), mejor = hist.metricas(r.filas).mejor, primero = tab.mejoresFurnis(r.filas)[0];
    if (mejor && mejor.ganancia > 0) assert.deepEqual([primero.furni_id, primero.valor, primero.ventas, primero.unidades], [mejor.furni_id, mejor.ganancia, mejor.ventas, mejor.unidades], 'el primero es el «Mejor furni» del Historial: ' + p + ' ' + k);
    else assert.equal(primero, undefined);
  }
  assert.deepEqual(tab.mejoresFurnis(null), []);
  const resJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'vistas', 'Resumen.js'), 'utf8');
  assert.deepEqual(tab.DESTACADOS, ['cobrar', 'vendidos', 'mejores', 'dormido']);
  assert.deepEqual([...resJs.slice(resJs.indexOf("nombre: 'Lista'")).matchAll(/\['(cobrar|vendidos|mejores|dormido)', '([^']+)'/g)].map((m) => [m[1], m[2]]),
    [['cobrar', 'Más por vender'], ['vendidos', 'Más vendidos'], ['mejores', 'Mejores furnis'], ['dormido', 'Capital dormido']], 'las 4 pestañas de Destacados');

  // Los chips de keko y el keko guardado.
  const chipsT = tab.kekosDelResumen(comprasT, kekosT);
  assert.deepEqual(chipsT.map((k) => k.clave), ['zbodega', 'sol_demo', '-demonoche', 'demo4.8', '']);
  assert.deepEqual([tab.kekoVigente('borrado', chipsT), tab.kekoVigente('', chipsT), tab.kekoVigente('todos', []), tab.kekoVigente('zbodega', chipsT)], ['todos', '', 'todos', 'zbodega']);

  // Todo junto, con un keko elegido.
  const tbT = tab.tablero({ compras: comprasT, filas: filasT, kekos: kekosT, auditoria: audT, porAsignar: paT, fantasmas: fzT }, { keko: 'sol_demo', periodo: '30' }, ahoraT);
  assert.deepEqual([tbT.capital.total.costo, tbT.porCobrar.ganancia, tbT.realizado.ganancia, tbT.variacion.tipo, tbT.atencion.length, tbT.porKeko.length, tbT.destacados.dormido.lotes.length],
    [472 + 300 + 900, 957, 57, 'nuevo', 3, 5, 1], 'el keko filtra todo menos la tabla «Por keko» (sirve para cambiar de keko)');

  // Las preferencias: se recuerdan; lo roto o raro vuelve a lo de siempre.
  const memT = { datos: {}, getItem(k) { return this.datos[k] || null; }, setItem(k, v) { this.datos[k] = v; } };
  tab.guardarPreferencias(memT, { keko: 'sol_demo', periodo: '7', moneda: 'L', destacados: 'dormido' });
  assert.deepEqual(tab.leerPreferencias(memT), { keko: 'sol_demo', periodo: '7', moneda: 'L', destacados: 'dormido' });
  for (const x of tab.DESTACADOS) { tab.guardarPreferencias(memT, { ...tab.PREFERENCIAS_INICIALES, destacados: x }); assert.equal(tab.leerPreferencias(memT).destacados, x, 'la pestaña de Destacados se recuerda'); }
  assert.deepEqual(tab.leerPreferencias({ getItem: () => '{"keko":" Sol_Demo ","periodo":"90","moneda":"lg","destacados":"x"}' }), { ...tab.PREFERENCIAS_INICIALES, keko: 'sol_demo' });
  const rotoT = { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); } };
  assert.deepEqual([tab.leerPreferencias(rotoT), tab.leerPreferencias(null), tab.leerPreferencias({ getItem: () => '{roto' })], [tab.PREFERENCIAS_INICIALES, tab.PREFERENCIAS_INICIALES, tab.PREFERENCIAS_INICIALES]);
  tab.guardarPreferencias(rotoT, tab.PREFERENCIAS_INICIALES);
  assert.deepEqual(tab.PREFERENCIAS_INICIALES, { keko: 'todos', periodo: '30', moneda: 'cr', destacados: 'cobrar' }, 'al abrir: todos los kekos, 30 dias, creditos (la clave guardada sigue siendo «cr») y «Más por vender»');
  // En TODA la app el Lingo es «L» (v2.0.0) y el credito «c» (30-12-2026), sin iconos: ninguna
  // pantalla ni aviso dice «cr» o «lg», usa el diamante ni escribe «N lingos» detras de una cifra.
  const jsDe = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? jsDe(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);
  // Los textos entre comillas de un archivo (sin sus comentarios) que cumplen `regla`, sin repetir.
  const textosCon = (archivo, regla) => [...new Set((fs.readFileSync(archivo, 'utf8').replace(/^\s*\/\/.*$/gm, '').match(/'(?:[^'\\\n]|\\.)*'/g) || []).filter((t) => regla.test(t.slice(1, -1))))];
  assert.deepEqual(textosCon(path.join(__dirname, '..', 'backend', 'core', 'avisos.js'), /(^|[ (\d])cr(?=$|[ ).,:;·/])/), [], 'los avisos del sistema tambien dicen «c»');
  for (const archivo of jsDe(path.join(__dirname, '..', 'public', 'js')).filter((f) => path.basename(f) !== 'iconos.js')) {
    assert.doesNotMatch(fs.readFileSync(archivo, 'utf8'), /' lg\b|'diamond'|\+ ' lingos/, path.relative(path.join(__dirname, '..'), archivo) + ': el Lingo es «L», sin «lg», sin diamante y sin «N lingos»');
    if (path.basename(archivo) !== 'changelogs.js') assert.deepEqual(textosCon(archivo, /(^|[ (\d])cr(?=$|[ ).,:;·/])/), /(tablero|Resumen)\.js$/.test(archivo) ? ["'cr'"] : [], path.basename(archivo) + ': el credito es «c» (la clave guardada, no)');
    // «Por cobrar» se llama «por vender» en lo que se lee (v2.3.0); las novedades viejas no se reescriben.
    if (path.basename(archivo) !== 'changelogs.js') assert.doesNotMatch(fs.readFileSync(archivo, 'utf8').replace(/^\s*\/\/.*$/gm, ''), /por cobrar/i, path.basename(archivo) + ': en pantalla dice «por vender»');
  }
  const resumenVista = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'vistas', 'Resumen.js'), 'utf8');
  for (const texto of ["'Ganancia por vender'", "h('span', null, 'Por vender')", "['cobrar', 'Más por vender',"]) assert.ok(resumenVista.includes(texto), 'el Resumen dice ' + texto + ' (la clave guardada sigue siendo «cobrar»)');
  ok('Resumen (logica): la cifra doble (c y L, sin iconos; en toda la app el credito es «c» y el Lingo «L», sin «cr», «lg» ni diamante); capital, por cobrar y ventas iguales al Resumen viejo; periodos con el dia local y su periodo anterior (tambien «Este mes» en enero y en marzo); variacion; capital dormido desde 14 dias; la bandeja de avisos por prioridad y por keko (cada uno dice de cual); por keko suma el total; destacados; preferencias con almacenamiento roto');

  // ── «El titular» (30-12-2026): la curva, la comparacion en palabras y su vista ──
  const cur = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'curva.js')).href);
  for (const p of ['7', '30', 'mes', 'todo']) for (const k of ['todos', 'sol_demo', 'zbodega', '-demonoche', '']) {
    const real = realT(p, k), c = cur.acumulada(tab.serieRendimiento(filasT, p, k, ahoraT), real.ganancia, ahoraT), n = c.puntos.length;
    if (!n) { assert.equal(real.filas.length === 0 || p === 'todo', true); continue; }
    casiT(c.puntos[n - 1].acumulado, real.ganancia, `la curva termina en la cifra grande (${p}, ${k})`);
    casiT(c.inicio + c.puntos.reduce((s, x) => s + x.ganancia, 0), real.ganancia, 'y suma tramo a tramo');
    assert.equal(c.puntos[n - 1].hastaTexto, 'Hasta hoy');
  }
  const todoC = cur.acumulada(tab.serieRendimiento(filasT, 'todo', 'todos', ahoraT), 332, ahoraT);
  casiT(todoC.inicio, realT('todo').filas.filter((f) => !f.dia).reduce((s, f) => s + Number(f.ganancia || 0), 0), 'lo vendido sin dia (el Excel) va de entrada');
  const diaC = cur.acumulada(tab.serieRendimiento(filasT, '30', 'todos', ahoraT), 182, ahoraT);
  assert.deepEqual([diaC.inicio, diaC.puntos[0].hastaTexto, diaC.puntos[0].tramo, diaC.puntos[29].tramo], [0, 'Hasta el 10 sept', 'Ese día', 'Hoy']);
  const puntoC = (clave, hasta, ganancia) => ({ clave, desde: clave, hasta, ganancia, ventas: 1, porAsignar: 0 });
  const semC = cur.acumulada({ por: 'semana', puntos: [puntoC('2026-09-28', '2026-10-04', 5), puntoC('2026-10-05', '2026-10-09', -2)] }, 3, ahoraT);
  assert.deepEqual(semC.puntos.map((x) => [x.hastaTexto, x.tramo, x.acumulado]), [['Hasta el 4 oct', 'Esa semana', 5], ['Hasta hoy', 'Esta semana', 3]]);
  assert.deepEqual(cur.acumulada({ por: 'mes', puntos: [puntoC('2026-09-01', '2026-09-30', 1), puntoC('2026-10-01', '2026-10-09', 1)] }, 2, ahoraT).puntos.map((x) => x.tramo), ['Ese mes', 'Este mes']);
  assert.deepEqual([cur.acumulada(null, 0, ahoraT).puntos, cur.trazo([]), cur.trazo([[1, 2]]), cur.trazo([[0, 0], [3, 3]])], [[], '', 'M1 2', 'M0 0C1 1 2 2 3 3']);
  // La linea no inventa picos: los puntos de control de cada tramo quedan entre sus dos extremos.
  const ptsC = [[0, 10], [10, 10], [20, 40], [30, 41], [40, 15], [50, 15]], nC = cur.trazo(ptsC).split('C').slice(1).map((t) => t.split(' ').map(Number));
  nC.forEach((t, i) => { const [a, b] = [ptsC[i][1], ptsC[i + 1][1]].sort((x, y) => x - y); assert.ok([t[1], t[3]].every((y) => y >= a - 0.1 && y <= b + 0.1), 'tramo ' + i); });
  assert.deepEqual([0, 0.9, 7.2, 418, 9565, 10076, 25000].map(cur.pasoEje), [0, 0.25, 2, 200, 2500, 5000, 10000], 'como mucho tres lineas, en numeros redondos');
  for (const max of [3, 41, 199, 5001, 87654]) assert.ok(max / cur.pasoEje(max) < 4 && max / cur.pasoEje(max) >= 1, 'el eje de ' + max);
  assert.deepEqual([cur.marcasEje(diaC.puntos, 'dia', ahoraT).map((m) => m.i), cur.marcasEje([], 'dia', ahoraT), cur.marcasEje(semC.puntos.concat(semC.puntos), 'semana', ahoraT).map((m) => m.texto)], [[0, 7, 15, 22], [], ['28 sept', 'oct', 'sept']]);
  const fraseT = (v, p) => tab.fraseVariacion(v, tab.textoPeriodo(p, ahoraT).comparado);
  assert.deepEqual([fraseT({ tipo: 'sube', valor: 0.1239 }, '30'), fraseT({ tipo: 'baja', valor: -0.5 }, 'mes'), fraseT({ tipo: 'nuevo', valor: null }, '7'), fraseT({ tipo: 'nuevo', valor: null }, 'mes'), fraseT({ tipo: 'igual', valor: 0 }, '7'), fraseT({ tipo: 'baja', valor: null }, '7'), fraseT(null, '30'), fraseT({ tipo: 'sube', valor: 1 }, 'todo')],
    ['Un 12,4% más que los 30 días anteriores.', 'Un 50,0% menos que del 1 al 9 de septiembre.', 'En los 7 días anteriores no hubo ganancia.', 'Del 1 al 9 de septiembre no hubo ganancia.', 'Lo mismo que los 7 días anteriores.', 'Menos que los 7 días anteriores.', '', '']);
  // La vista: sin tarjetas; la otra moneda solo en el globo, del color del tema; el titular vivo.
  assert.ok(!/className: 'card|title: /.test(resumenVista), 'el Resumen no usa tarjetas ni el globo blanco del sistema');
  assert.ok(resumenVista.includes("'data-tip': c.secundaria.texto + ' ' + c.secundaria.unidad") && resumenVista.includes('p.hastaTexto') && resumenVista.includes('p ? p.acumulado : real.ganancia'));
  const appJsR = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  for (const pieza of ["id: 'cab-vista'", "id: 'cab-acciones'", 'h(Globo)']) assert.ok(appJsR.includes(pieza), 'app.js: ' + pieza);

  // Los temas «Grafito» y «Plomo»: el texto y los colores se leen (4,5:1) sobre el fondo, las
  // tarjetas y su propia etiqueta; lo elegido de un selector y los botones verdes, tambien.
  const cssR = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'styles.css'), 'utf8');
  const luz = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const contraste = (a, b) => { const [x, y] = [luz(a), luz(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const temas = {};
  for (const [nombre, regla] of [['Grafito', /:root,\[data-theme="dark"\]\{([^}]+)\}/], ['Plomo', /\[data-theme="light"\]\{\n([^}]+)\}/]]) {
    const t = temas[nombre] = Object.fromEntries([...regla.exec(cssR)[1].matchAll(/--([\w-]+):(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
    const lee = (texto, fondo) => assert.ok(contraste(t[texto], t[fondo]) >= 4.5, `${nombre}: --${texto} sobre --${fondo} (${contraste(t[texto], t[fondo]).toFixed(2)})`);
    for (const texto of ['text', 'text2', 'text3', 'green', 'blue', 'red', 'yellow', 'purple', 'gold']) for (const fondo of ['bg', 'bg2', 'bg3']) lee(texto, fondo);
    for (const color of ['green', 'blue', 'red', 'yellow', 'purple']) { lee(color, color + '-bg'); lee('text2', color + '-bg'); }
    for (const texto of ['text', 'text2', 'text3', 'green']) lee(texto, 'lado');
    lee('bg', 'text'); lee('boton', 'green2'); lee('boton', 'green3');
  }
  assert.deepEqual([temas.Grafito.bg, temas.Plomo.bg, Object.keys(temas.Grafito).sort().join()], ['#1f1f1f', '#d2d4d5', Object.keys(temas.Plomo).sort().join()], 'los dos temas aprobados, con los mismos tokens');
  for (const archivo of [['public', 'css', 'styles.css'], ['electron', 'main.js'], ['electron', 'inicio.html']]) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', ...archivo), 'utf8'), /#0d1117|#161b22|#2ea043|#238636/, archivo.join('/') + ': sin los colores viejos');
  ok('Resumen «El titular»: la curva termina en la ganancia realizada en cada periodo y keko, sin picos inventados; rotulos por dia, semana y mes; la comparacion en palabras; una moneda a la vista y sin tarjetas; Grafito y Plomo con 4,5:1 de contraste en textos, colores, etiquetas y botones');

  // ── Kekos manuales (v2.1.0): sin caducidad y con el precio editable (core/kekos.js,
  // core/caducidad.js, core/tablero.js y core/precio.js) ──
  const kekM = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'kekos.js')).href);
  const preM = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'precio.js')).href);
  const snM = kekM.clavesSniper(kekosT);
  assert.deepEqual([kekM.clavesSniper(null), kekM.clavesSniper(undefined), Object.keys(snM).sort()], [null, null, ['-demonoche', 'demo4.8', 'sol_demo']]);
  assert.deepEqual([{ keko: 'zBodega' }, { keko: ' ZBODEGA ' }, { keko: 'SOL_DEMO' }, { keko: null }, { keko: '' }, { keko: 'Bodega nueva' }].map((l) => kekM.enKekoManual(l, snM)),
    [true, true, false, false, false, true], 'manual: el keko que no es de un Sniper (tambien el que la lista no conoce); sin keko, nunca');
  assert.deepEqual([kekM.enKekoManual({ keko: 'zBodega' }, null), kekM.enKekoManual({ keko: 'zBodega' }, kekM.clavesSniper([]))], [false, true],
    'sin la lista de kekos, nada es manual; con la lista vacia, todo keko lo es');

  // La caducidad que se muestra: en un keko manual no se sigue (aunque lo hubiera publicado el
  // Sniper o no diga quien); en uno con Sniper y en «Sin keko», como siempre. Retirar no cambia.
  const pubM = (id, keko, horas, extra) => pubC(id, horas, { keko, ...extra });
  const lotesM = [pubM(1, 'zBodega', 200, { publicado_por: 'manual' }), pubM(2, 'zBodega', 300, { publicado_por: null, cantidad: 2 }),
    pubM(3, 'Sol_Demo', 200, { cantidad: 3 }), pubM(4, null, 400), pubM(5, 'Sol_Demo', 10)];
  assert.deepEqual(lotesM.map((l) => cad.sigueCaducidad(l, snM)), [false, false, true, true, true]);
  assert.deepEqual(lotesM.map((l) => cad.caducadaVisible(l, AHORA_C, snM)), [false, false, true, true, false]);
  assert.deepEqual([cad.unidadesCaducadas(lotesM, AHORA_C), cad.unidadesCaducadas(lotesM, AHORA_C, snM), cad.unidadesCaducadas(lotesM, AHORA_C, null)], [7, 4, 7],
    'la etiqueta «N caducadas» sin lo de los kekos manuales; sin la lista, como antes');
  assert.deepEqual(lotesM.map((l) => cad.retirable(l, AHORA_C)), [true, true, true, true, false], 'lo que se puede retirar sigue siendo lo de la base');

  // El Resumen: con -DemoNoche como keko manual, su caducada y su «caduca hoy» dejan de avisar.
  const snSinJ = kekM.clavesSniper(kekosT.map((k) => (k.nombre === '-DemoNoche' ? { ...k, origen: 'manual' } : k)));
  const atM = (sn) => tab.atencion({ ...fuentesT, sniper: sn }, 'todos', ahoraT).map((a) => a.tipo);
  assert.deepEqual(atM(snM), atT('todos').map((a) => a.tipo), 'con los kekos de verdad, la bandeja de siempre');
  assert.deepEqual(atM(snSinJ), ['perdida', 'por_asignar', 'por_revisar', 'fantasmas', 'auditoria'], 'en un keko manual, sin «caducadas» ni «caduca hoy»');
  const tabM = tab.tablero({ compras: comprasT, filas: filasT, kekos: kekosT, sniper: snSinJ, auditoria: audT, porAsignar: paT, fantasmas: fzT }, { keko: 'todos', periodo: '30' }, ahoraT);
  assert.equal(tabM.atencion.some((a) => a.tipo === 'caducadas' || a.tipo === 'caducan_hoy'), false, 'tablero pasa `sniper` a la bandeja');

  // El plan de cambiar el precio (core/precio.js): lo que hara cambiar_precio_lista.
  const pubP = (id, horas, cantidad, compra, lista, extra) => ({ id, estado: 'publicado', keko: 'zBodega', cantidad, precio_compra_cr: compra, precio_lista: lista,
    moneda_lista: 'creditos', precio_lista_cr: lista, publicado_por: 'manual', publicado_en: new Date(AHORA_C - horas * HC).toISOString(), ...extra });
  const lotesP = [pubP(53, 72, 2, 300, 420), pubP(52, 240, 1, 280, 360), pubP(51, 290, 2, 260, 360), pubP(56, 720, 2, 300, 9, { moneda_lista: 'lingos', precio_lista_cr: 450 })];
  assert.deepEqual([preM.precioEditable(lotesP[0], snM), preM.precioEditable({ ...lotesP[0], keko: 'Sol_Demo' }, snM), preM.precioEditable({ ...lotesP[0], keko: null }, snM),
    preM.precioEditable({ ...lotesP[0], estado: 'comprado' }, snM), preM.precioEditable(lotesP[0], null)], [true, false, false, false, false],
    'solo lo publicado en un keko manual; nunca en uno con Sniper ni sin keko, ni sin la lista de kekos');
  const grP = preM.gruposDePrecio(lotesP.concat([{ id: 60, estado: 'vendido', keko: 'zBodega', cantidad: 1, precio_lista: 360, moneda_lista: 'creditos', precio_lista_cr: 360 }]));
  assert.deepEqual(grP.map((g) => [g.moneda_lista, g.precio_lista, g.unidades, g.lotes.map((l) => l.id)]), [['creditos', 360, 3, [51, 52]], ['creditos', 420, 2, [53]], ['lingos', 9, 2, [56]]],
    'por precio y moneda, del mas barato al mas caro (sin lo vendido); dentro, lo publicado hace mas tiempo primero');
  let plP = preM.planCambioPrecio(grP[0], 3, 400);
  assert.deepEqual([plP.valido, plP.error, plP.tomas.map((t) => [t.lote.id, t.toma, t.divide]), plP.antes, plP.ahora],
    [true, null, [[51, 2, false], [52, 1, false]], { lista: 360, comision: 8, neto: 352 }, { lista: 400, comision: 9, neto: 391 }]);
  assert.deepEqual([plP.costo, plP.entraAntes, plP.entraAhora, plP.gananciaAntes, plP.gananciaAhora, plP.perdida, plP.minimo], [800, 1056, 1173, 256, 373, false, 286]);
  plP = preM.planCambioPrecio(grP[0], 1, 250);
  assert.deepEqual([plP.valido, plP.tomas.map((t) => [t.lote.id, t.toma, t.divide]), plP.gananciaAhora, plP.perdida, plP.minimo], [true, [[51, 1, true]], -16, true, 266],
    'una parte: se divide el mas antiguo; con perdida se puede guardar (la ventana avisa con el minimo para no perder)');
  assert.deepEqual([preM.planCambioPrecio(grP[0], 4, 400).error, preM.planCambioPrecio(grP[0], 0, 400).valido, preM.planCambioPrecio(grP[0], 1.5, 400).valido],
    ['La cantidad debe estar entre 1 y 3.', false, false]);
  assert.deepEqual([preM.planCambioPrecio(grP[0], 1, 0).valido, preM.planCambioPrecio(grP[0], 1, 399.5).valido, preM.planCambioPrecio(grP[0], 1, NaN).error, preM.planCambioPrecio(grP[0], 1, NaN).ahora],
    [false, false, 'Escribe el precio de lista en créditos (un número entero mayor que 0).', null]);
  plP = preM.planCambioPrecio(grP[0], 2, 360);
  assert.deepEqual([plP.mismo, plP.valido, plP.error], [true, false, 'Es el mismo precio que ya tiene: escribe otro para guardar.']);
  plP = preM.planCambioPrecio(grP[2], 2, 9);
  assert.deepEqual([plP.mismo, plP.valido, plP.antes, plP.gananciaAntes, plP.ahora.neto], [false, true, { lista: 450, comision: 0, neto: 450 }, 300, 8],
    'en lingos no hay comision, y 9 cr no es «el mismo» precio que 9 L');
  ok('kekos manuales (logica): manual es el keko que no es de un Sniper (sin la lista de kekos, ninguno); su caducidad no se muestra ni avisa en el Resumen (retirar sigue igual); el plan de cambiar el precio: por precio y moneda, FIFO, divide el mas antiguo, antes → ahora con la comision, perdida con el minimo, el mismo precio no se guarda');

  // ── Las tablas unificadas (enero de 2027): core/columnas.js ──
  // Los mismos nombres y el mismo orden en las seis tablas. Es el glosario que aprobo el dueño: si una
  // vista necesita otra columna, se cambia alli y aqui.
  const colJs = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'columnas.js')).href);
  const titulosDe = (...a) => colJs.columnasDe(...a).map((c) => c.titulo), clavesDe = (...a) => colJs.columnasDe(...a).map((c) => c.clave);
  const TABLAS_U = ['mercadillo', 'comprado', 'publicado', 'vendido', 'por_asignar', 'historial'];
  assert.deepEqual(Object.fromEntries(TABLAS_U.map((x) => [x, titulosDe(x, 0)])), {
    mercadillo: ['Furni', 'Cant.', 'Costo c/u', 'Costo total', 'Lista c/u', 'Entraría total', 'Ganancia esp.', '% ROI', 'Publicado por', 'Caducidad', ''],
    comprado: ['Nº', 'Furni', 'Cant.', 'Costo c/u', 'Costo total', 'Días en mano', ''],
    publicado: ['Nº', 'Furni', 'Cant.', 'Costo c/u', 'Costo total', 'Lista c/u', 'Entraría total', 'Ganancia esp.', '% ROI', 'Caducidad', ''],
    vendido: ['Nº', 'Furni', 'Cant.', 'Costo c/u', 'Costo total', 'Venta c/u', 'Entró total', 'Ganancia', '% ROI', 'Fecha venta', 'Vendido por', ''],
    por_asignar: ['Fecha venta', 'Furni', 'Keko', 'Venta c/u', 'Entró total', 'Por qué no se asignó', ''],
    historial: ['Hora', 'Furni', 'Keko', 'Cant.', 'Costo c/u', 'Costo total', 'Venta c/u', 'Entró total', 'Ganancia', '% ROI', 'Vendido por'],
  }, 'el glosario y el orden, con sitio para todas');
  // Lo que sale en cada escalon, de mas a menos ancho.
  const salen = (x, e) => clavesDe(x, 0).filter((k) => !clavesDe(x, e).includes(k));
  assert.deepEqual(TABLAS_U.map((x) => Array.from({ length: colJs.ultimoEscalon(x) }, (_, e) => salen(x, e + 1))), [
    [['cu'], ['cu', 'roi', 'por'], ['cu', 'costo', 'entraria', 'roi', 'por']], [['cu']], [['cu'], ['cu', 'roi'], ['cu', 'costo', 'entraria', 'roi']],
    [['cu', 'venta'], ['cu', 'venta', 'roi', 'por']], [['motivo', 'bot']], [['cu', 'venta'], ['keko', 'cu', 'venta', 'por']]], 'primero se van las c/u: su total queda al lado');
  assert.deepEqual([titulosDe('mercadillo', 3)[3], titulosDe('publicado', 3)[4], titulosDe('vendido', 2)[5]], ['Gan. esp.', 'Gan. esp.', 'Ganancia'], 'con muy poco ancho, el titulo corto');
  assert.deepEqual(colJs.ocultasDe('mercadillo', colJs.columnasDe('mercadillo', 2)), { cu: true, roi: true, por: true });
  assert.deepEqual(TABLAS_U.map((x) => colJs.ocultasDe(x, colJs.columnasDe(x, 0))), TABLAS_U.map(() => ({})));
  // Un keko manual no tiene Caducidad: su sitio lo toma «Publicado por», y los numeros siguen alineados.
  for (let e = 0; e <= colJs.ultimoEscalon('mercadillo'); e++) {
    const conS = colJs.columnasDe('mercadillo', e), conM = colJs.columnasDe('mercadillo', e, true), i = conM.findIndex((c) => c.clave === 'por');
    assert.ok(!conM.some((c) => c.clave === 'cad') && conM[i].titulo === 'Publicado por', 'manual, escalon ' + e);
    assert.deepEqual(colJs.anchosDe(conM).slice(0, i), colJs.anchosDe(conS).slice(0, i), 'los numeros, con los mismos anchos');
    assert.equal(colJs.anchosDe(conM).reduce((s, x) => s + x, 0), colJs.anchosDe(conS).reduce((s, x) => s + x, 0), 'y la misma suma');
  }
  // Las cifras a la derecha; lo c/u en gris y los totales en blanco, en todas las tablas.
  const todasU = [...new Set(TABLAS_U.flatMap((x) => clavesDe(x, 0)))];
  assert.deepEqual(todasU.filter((k) => colJs.claseDe(k) === 'r cu').sort(), ['cu', 'lista', 'venta']);
  assert.deepEqual(todasU.filter((k) => colJs.claseDe(k) === 'r total').sort(), ['costo', 'entraria', 'entro', 'gan']);
  assert.deepEqual(todasU.filter((k) => colJs.aLaDerecha(k)).sort(), ['bot', 'cant', 'costo', 'cu', 'entraria', 'entro', 'gan', 'lista', 'roi', 'venta']);
  for (const x of TABLAS_U) for (const c of colJs.columnasDe(x, 0)) if (/ c\/u$| total$|^Ganancia|ROI$/.test(c.titulo)) assert.ok(c.ayuda, x + ': la ayuda de ' + c.titulo);
  assert.deepEqual([colJs.conFecha(colJs.columnasDe('historial', 0))[0], colJs.conFecha(colJs.columnasDe('historial', 2))[0]].map((c) => [c.clave, c.titulo, c.ancho]),
    [['hora', 'Fecha venta', 112], ['hora', 'Fecha venta', 112]], 'el Historial por dinero: la primera columna dice tambien el dia');
  // Cada vista toma de ahi sus columnas y tiene una celda por cada una.
  const fuenteV = (v) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'vistas', v + '.js'), 'utf8').replace(/\r\n/g, '\n');
  const mercJs = fuenteV('Mercadillo');
  const celdasDe = (codigo, ini, fin, sangria, que) => {
    const i = codigo.indexOf(ini); assert.ok(i >= 0, que); const cuerpo = codigo.slice(i, codigo.indexOf(fin, i));
    return [...cuerpo.matchAll(new RegExp('\\n {' + sangria + '}([a-z]+): (?:celda\\(\'([a-z]+)\'|h\\(\'td\', \\{ key: \'([a-z]+)\')', 'g'))].map((m) => { assert.equal(m[1], m[2] || m[3], que + ': la clave de la celda'); return m[1]; }).sort();
  };
  const unionU = (...xs) => [...new Set(xs.flatMap((x) => clavesDe(x, 0)))].sort();
  assert.deepEqual(celdasDe(mercJs, 'var celdas = {', '\n    };', 6, 'Mercadillo'), unionU('mercadillo'));
  assert.deepEqual(celdasDe(fuenteV('Historial'), 'var celdas = {', '\n    };', 6, 'Historial'), unionU('historial'));
  assert.deepEqual(celdasDe(fuenteV('Inventario'), 'function celdasLote(', '\n}\n', 4, 'un lote'), unionU('comprado', 'publicado', 'vendido'));
  assert.deepEqual(celdasDe(fuenteV('Inventario'), 'function celdasGrupo(', '\n}\n', 4, 'un furni'), unionU('comprado', 'publicado', 'vendido').filter((k) => k !== 'num'), 'en la fila del furni, el numero es la flecha');
  assert.deepEqual(celdasDe(fuenteV('Inventario'), "className: 'fila' + (angosta ? ' pa-arriba' : '') }, enOrden(cols, {", '\n            }));', 14, 'por asignar'), unionU('por_asignar'));
  for (const [v, tablas] of [['Mercadillo', ["'mercadillo'"]], ['Inventario', ['pestana', "'por_asignar'"]], ['Historial', ["'historial'"]]]) {
    for (const x of tablas) assert.ok(fuenteV(v).includes('useEscalon(minimosDe(' + x + '))') && fuenteV(v).includes('columnasDe(' + x + ', '), v + ': sus columnas salen de core/columnas.js');
  }
  // Ningun nombre viejo en la interfaz (las novedades de versiones anteriores cuentan lo de entonces).
  const fuentesU = []; (function recorre(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const r = path.join(d, f.name); if (f.isDirectory()) { if (f.name !== 'datos') recorre(r); } else if (f.name.endsWith('.js')) fuentesU.push(r); } })(path.join(__dirname, '..', 'public', 'js'));
  for (const f of fuentesU) {
    const visible = fs.readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/ \/\/ .*$/gm, '');
    for (const viejo of [/Te entraría/, /Ya ganaste/, /Compra c\/u/, /Costo prom/, /Precio c\/u/, /Precio de lista c\/u/, /Entró c\/u/, /Precio por unidad/, /'Invertido'/, /'Origen'/, /'Publicados'/, /\bmargen (?:del|de|',)/i, /'Margen'/, /'Publicado por ti'/]) assert.doesNotMatch(visible, viejo, path.basename(f) + ': nombre viejo');
  }
  // Las ventanas y la Auditoria, con los mismos nombres.
  const modalU = (n) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'modales', n + 'Modal.js'), 'utf8');
  for (const [n, textos] of [['Compra', ["label: 'Costo c/u'"]], ['Publicar', ['Lista c/u']], ['Vender', ['Venta c/u', "' · ROI '"]], ['VenderFurni', ['Venta c/u', "' · ROI '"]], ['VentaManual', ['Venta c/u', "' · ROI '"]], ['CambiarPrecio', ["fila('Lista c/u'", "fila('Entraría total ("]]]) {
    for (const x of textos) assert.ok(modalU(n).includes(x), n + ': ' + x);
  }
  for (const v of ['Resumen', 'Historial']) assert.ok(fuenteV(v).includes('con un ROI del'), v + ': la frase dice ROI');
  ok('tablas unificadas: los mismos nombres y el mismo orden en Mercadillo, Inventario e Historial, de una sola fuente; por escalones, primero salen las c/u (su total queda al lado) y el detalle dice lo que sale; en un keko manual, sin Caducidad y con los numeros alineados; lo c/u en gris y los totales en blanco; una celda por columna y ningun nombre viejo en la interfaz');

  // ── La letra (enero de 2027): Inter, dentro de la app ──
  // Igual en Windows y en Mac y sin internet. El archivo y su licencia, tal cual los publica su autor (v4.1).
  const raizL = (...p) => path.join(__dirname, '..', ...p), leerL = (...p) => fs.readFileSync(raizL(...p), 'utf8').replace(/\r\n/g, '\n');
  const huellaL = (f) => crypto.createHash('sha256').update(fs.readFileSync(raizL('public', 'fuentes', f))).digest('hex');
  assert.deepEqual(fs.readdirSync(raizL('public', 'fuentes')).sort(), ['Inter-LICENSE.txt', 'InterVariable.woff2'], 'la fuente, con su licencia al lado');
  assert.deepEqual([huellaL('InterVariable.woff2'), huellaL('Inter-LICENSE.txt')], ['693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3', '262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a'], 'Inter 4.1, sin tocar');
  assert.match(leerL('public', 'fuentes', 'Inter-LICENSE.txt'), /Copyright \(c\) 2016 The Inter Project Authors[\s\S]*SIL OPEN FONT LICENSE Version 1\.1/);
  assert.ok(/^public\/fuentes\/\* -text$/m.test(leerL('.gitattributes')) && leerL('README.md').includes('public/fuentes/Inter-LICENSE.txt'), 'git no la cambia, y el README dice su licencia');
  assert.ok(paquete.build.files.includes('public/**/*') && !paquete.build.files.some((f) => /^!.*(fuentes|woff|LICENSE|\.txt)/.test(f)), 'va en el instalador, con su licencia');
  // La app la carga de su propio servidor; la pantalla de inicio, que se abre antes, del archivo.
  const cssL = leerL('public', 'css', 'styles.css'), inicioL = leerL('electron', 'inicio.html'), indexL = leerL('public', 'index.html');
  const carasL = (t) => [...t.matchAll(/@font-face\{([^}]*)\}/g)].map((m) => m[1]);
  const caraL = (url) => [`font-family:'Inter';src:url('${url}') format('woff2');font-weight:100 900;font-style:normal;font-display:block`];
  assert.deepEqual([carasL(cssL), carasL(inicioL)], [caraL('/fuentes/InterVariable.woff2'), caraL('../public/fuentes/InterVariable.woff2')], 'la misma fuente, con todos sus pesos, en los dos sitios');
  assert.ok(fs.existsSync(path.join(raizL('electron'), '../public/fuentes/InterVariable.woff2')) && /Content-Security-Policy" content="default-src 'none';[^"]*font-src file:"/.test(inicioL), 'la pantalla de inicio puede leerla');
  assert.match(indexL, /<link rel="preload" href="\/fuentes\/InterVariable\.woff2" as="font" type="font\/woff2" crossorigin>/, 'se pide desde el principio');
  // Ninguna otra letra en ningun sitio: todo hereda de body, y la monoespaciada es solo de .mono y .codigo.
  assert.match(cssL, /:root\{--letra:'Inter',system-ui,sans-serif;--letra-codigo:'Cascadia Code',Consolas,Menlo,monospace\}/);
  const sinCaras = (t) => t.replace(/@font-face\{[^}]*\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const reglasL = [...sinCaras(cssL).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
  assert.deepEqual(reglasL.flatMap(([s, r]) => [...r.matchAll(/font-family:([^;]+)/g)].filter((m) => m[1] !== 'inherit').map((m) => [s, m[1]])), [['body', 'var(--letra)'], ['.mono', 'var(--letra-codigo)'], ['.codigo', 'var(--letra-codigo)']]);
  assert.deepEqual([...sinCaras(inicioL).matchAll(/font-family:([^;}]+)/g)].map((m) => m[1]), ["'Inter',system-ui,sans-serif"]);
  assert.ok(reglasL.some(([s, r]) => s === 'button,input,select,textarea' && /font-family:inherit/.test(r)), 'los botones y las casillas tambien');
  const pesosL = [...cssL.matchAll(/font-weight:(\d+)[;}]/g)].map((m) => Number(m[1])); assert.ok(pesosL.length > 50 && pesosL.every((p) => p >= 100 && p <= 900));
  // .mono, solo en claves, tokens, nombres de archivo y el informe de errores.
  const monoL = {};
  (function recorre(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const r = path.join(d, f.name); if (f.isDirectory()) { recorre(r); continue; } if (!f.name.endsWith('.js')) continue;
    const t = fs.readFileSync(r, 'utf8').replace(/^\s*\/\/.*$/gm, ''); assert.doesNotMatch(t, /fontFamily|fonts\.googleapis|fonts\.gstatic/, f.name + ': ninguna letra suelta');
    const n = (t.match(/'(?:[^'\n]* )?mono(?: [^'\n]*)?'/g) || []).length; if (n) monoL[f.name] = n; } })(raizL('public', 'js'));
  assert.deepEqual(monoL, { 'Barrera.js': 4, 'ErroresModal.js': 2, 'TarjetaWidget.js': 1, 'WidgetModal.js': 1, 'Acceso.js': 2, 'Ajustes.js': 1 }, 'las cifras no llevan otra letra');
  // Las cifras, del mismo ancho: se alinean en columna. Solo ellas (en Inter tambien se ensanchan los guiones de un nombre).
  const tabularL = reglasL.filter(([, r]) => /font-variant-numeric/.test(r)); assert.equal(tabularL.length, 1, 'una sola regla');
  for (const s of ['.tabla td.r', '.tabla td.num', '.cp-tabla td', '.inp-num', '.md dd', '.h-hora', '.caducidad', '.h-cuentas dd', '.rz-n', '.rz-fila>span:not(:first-child)', '.cap b', '.globo-fila>span', '.par-valor']) assert.ok(tabularL[0][0].split(',').map((x) => x.trim()).includes(s), 'tabulares: ' + s);
  assert.deepEqual(todasU.filter((k) => /^(cant|cu|costo|lista|entraria|gan|roi|venta|entro)$/.test(k) && !/^r\b/.test(colJs.claseDe(k))), [], 'cada columna de cifras es .r');
  // Los titulos, como en Resumen: «Costo total», nunca en mayusculas.
  assert.doesNotMatch(cssL, /text-transform:uppercase/);
  // El nombre del furni baja lo que Inter ensancha; en las tablas, si no cabe, sigue en otra linea.
  const reglaL = (s) => reglasL.filter(([x]) => x === s).map(([, r]) => r).join(';');
  assert.match(reglaL('.furni-nombre'), /font-size:\.964em/); assert.match(reglaL(':is(.tabla-merc,.iv-tabla,.pa-tabla,.h-tabla) .furni-nombre'), /white-space:normal/);
  assert.match(reglaL(':is(.tabla-merc,.iv-tabla) .btn-chico'), /padding:3px 8px/); assert.match(reglaL(':is(.merc-ang,.iv-tabla.iv-ang) .btn-chico'), /padding:3px 6px/);
  // Un rango de precios, con poco ancho, va sin icono aunque sea corto («1.688–1.713» se salia a 1000 px).
  const fmtL = await import(pathToFileURL(raizL('public', 'js', 'core', 'format.js')).href);
  assert.deepEqual(['159', '437–443', '1.688–1.713', '12.990–13.450', '128.500 L más'].map(fmtL.claseRango), ['', ' rango', ' rango', ' rango largo', ' largo']);
  assert.match(reglaL(':is(.merc-ang,.iv-tabla.iv-ang) :is(.btn-chico,.rango) svg'), /display:none/);
  for (const v of ['Mercadillo', 'Inventario']) assert.equal((fuenteV(v).match(/claseRango\(props\.texto\)/g) || []).length, 2, v + ': con lapiz y con candado');
  ok('la letra: Inter 4.1 dentro de la app y en el instalador, con su licencia (las dos, byte a byte las de su autor), tambien en la pantalla de inicio; ninguna otra letra en la interfaz, y la monoespaciada solo para codigo, claves, tokens, archivos y el informe de errores; las cifras, tabulares; los titulos sin mayusculas; los nombres se leen enteros y un rango de precios cabe a 1000 px');

  // El % ROI: la ganancia esperada neta sobre lo que costo, la misma cuenta que el margen del Resumen.
  const fmtM = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'format.js')).href);
  const lotesRoi = (compra, lista, cantidad, moneda) => [{ estado: 'publicado', cantidad, precio_compra_cr: compra, precio_lista_cr: lista, moneda_lista: moneda || 'creditos' }];
  const roiDe = (...a) => comG.roiPublicado(comG.resumenPublicado(lotesRoi(...a)));
  assert.deepEqual([roiDe(100, 150, 2), roiDe(200, 150, 1), roiDe(0, 150, 1), roiDe(100, 150, 1, 'lingos'), comG.roiPublicado(comG.resumenPublicado([])), comG.roiPublicado(null)], [0.46, -0.27, null, 0.5, null, null],
    'despues de la comision (en lingos no hay); lo que no costo nada no tiene ROI');
  for (const id of [...new Set(comprasT.filter((l) => l.estado === 'publicado').map((l) => l.furni_id))]) {
    const suyos = comprasT.filter((l) => l.estado === 'publicado' && l.furni_id === id), g = tab.porCobrar(suyos);
    casiT(comG.roiPublicado({ costo: g.costo, ganancia: g.ganancia }), g.margen, 'el ROI del furni ' + id + ' = su margen en el Resumen');
  }
  assert.deepEqual([0.4873, -0.0316, 0, null, undefined, 9.994, 12.345, -0.975].map(fmtM.fmtRoi), ['+48,7%', '-3,2%', '0,0%', '—', '—', '+999,4%', '+1.235%', '-97,5%'], 'con signo; desde 1.000 %, sin decimales; sin dato, raya');
  assert.deepEqual([[391, 0, -42].map(fmtM.fmtSigno), [391, 0, -42].map(fmtM.tonoDe), [312.64, 5].map(fmtM.redondo1)], [['+391', '0', '−42'], ['pos', '', 'neg'], [312.6, 5]], 'una ganancia: su signo y su color');
  // Cada fila publicada cuadra: Entraría total − Costo total = Ganancia esp.
  for (const ls of [lotesRoi(100, 150, 2), lotesRoi(22.5, 61, 5), lotesRoi(200, 150, 1), lotesRoi(100, 150, 3, 'lingos'), lotesRoi(100, 150, 2).concat(lotesRoi(120, 105, 1))]) { const r = comG.resumenPublicado(ls); casiT(r.neto - r.costo, r.ganancia, 'cuadra'); }

  // El detalle al hacer clic: solo lo que la fila no dice; con poco ancho, tambien las columnas que salieron.
  const detDe = (lotes, vendidos, ocultas) => comG.detallePublicado(comG.resumenPublicado(lotes), vendidos, ocultas).map((d) => [d.titulo, d.clave === 'roi' ? d.roi : d.valor, d.tono || '']);
  const dosP = lotesRoi(100, 150, 2).concat(lotesRoi(120, 105, 1));   // comision: 4 c/u y 3
  assert.deepEqual(detDe(dosP, []), [['Comisión', 11, ''], ['Mínimo c/u para no perder', comG.precioMinimoSinPerder(320 / 3), 'neg']], 'sin ventas en ese keko, dos datos; el minimo en rojo si algun lote esta por debajo');
  const ocultasM = (e) => colJs.ocultasDe('mercadillo', colJs.columnasDe('mercadillo', e)), titulosDet = (lotes, e) => detDe(lotes, [], ocultasM(e)).map((d) => d[0]);
  assert.deepEqual([0, 1, 2, 3].map((e) => titulosDet(dosP, e)), [['Comisión', 'Mínimo c/u para no perder'], ['Costo c/u', 'Comisión', 'Mínimo c/u para no perder'], ['Costo c/u', 'Comisión', '% ROI', 'Mínimo c/u para no perder'],
    ['Costo c/u', 'Entraría total', 'Comisión', '% ROI', 'Mínimo c/u para no perder']], 'lo que sale de la fila, en el detalle');
  assert.deepEqual(titulosDet(lotesRoi(100, 150, 1), 1), ['Comisión', 'Mínimo c/u para no perder'], 'de una sola unidad, el costo c/u es el total: no se repite');
  const ancD = comG.detallePublicado(comG.resumenPublicado(dosP), [], ocultasM(3));
  assert.deepEqual([ancD[0].valor, ancD[1].valor, ancD[1].cu, ancD[3].roi], [320 / 3, 394, { valor: 394 / 3, prom: true }, 74 / 320], 'los totales, con su c/u al lado («prom.» si los precios son distintos)');
  assert.deepEqual([comG.detallePublicado(comG.resumenPublicado(lotesRoi(100, 150, 2)), [])[0].cu, comG.detallePublicado(comG.resumenPublicado(lotesRoi(100, 150, 1)), [])[0].cu], [{ valor: 4, prom: false }, null]);
  // «Ganancia realizada»: de lo ya vendido de ese furni en ese keko, no de lo publicado; por eso dice cuantas son.
  const realizadaDe = (...vendidos) => { const d = comG.detallePublicado(comG.resumenPublicado(lotesRoi(100, 150, 2)), vendidos).at(-1); return [d.clave, d.titulo, d.valor, d.nota, d.signo, d.tono, d.pagada]; };
  assert.deepEqual(realizadaDe({ ganancia_cr: 30, comision_pagada_cr: 4, cantidad: 2 }, { ganancia_cr: -5, comision_pagada_cr: null, cantidad: 1 }), ['ganado', 'Ganancia realizada', 25, '3 ya vendidas', true, 'pos', 8]);
  assert.deepEqual(realizadaDe({ ganancia_cr: 108, comision_pagada_cr: 7, cantidad: 1 }), ['ganado', 'Ganancia realizada', 108, '1 ya vendida', true, 'pos', 7]);
  assert.deepEqual(realizadaDe({ ganancia_cr: -5, comision_pagada_cr: 4, cantidad: 2 }), ['ganado', 'Ganancia realizada', -5, '2 ya vendidas', true, 'neg', 8], 'si perdiste, en rojo');
  assert.deepEqual(realizadaDe({ ganancia_cr: 0, comision_pagada_cr: null, cantidad: 1234 }), ['ganado', 'Ganancia realizada', 0, '1.234 ya vendidas', true, '', 0], 'ni ganaste ni perdiste: sin color');
  assert.equal(detDe(lotesRoi(500000, 150, 1), [])[1][1], null, 'si ningun precio cubre el costo, raya');
  const detM = mercJs.slice(mercJs.indexOf('if (abiertoEste) {'), mercJs.indexOf('return trs;'));
  assert.ok(detM.includes('detallePublicado(r, x.vendidos, ocultas)'));
  assert.ok(/'Ver lotes'\)/.test(detM) && /manual \? h\('button'.*'Cambiar precio'\)/.test(detM), 'los enlaces: los lotes y, en un keko manual, el precio');
  assert.match(mercJs, /d\.signo \? fmtSigno\(d\.valor\) : fmtLg\(d\.valor\)/, 'la ganancia realizada, con su signo');
  const appJsM = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  assert.ok(appJsM.includes("modal.tipo === 'cambiar-precio' ? h(CambiarPrecioModal") && /onCambiarPrecio: function \(f, keko\)/.test(appJsM) && /onCambiarPrecioFurni:/.test(appJsM),
    'el lapiz abre la ventana desde el Mercadillo y desde Inventario › Publicado');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'vistas', 'Resumen.js'), 'utf8'), /sniper: sniper/, 'el Resumen pasa los kekos de Sniper al tablero');
  ok('Mercadillo (interfaz): cada fila cuadra (Entraría total − Costo total = Ganancia esp.); el % ROI, la misma cuenta que el del Resumen (con signo; sin costo, raya); el detalle, solo con lo que la fila no dice a ese ancho; «Ganancia realizada» con cuantas ya vendiste; la ventana del precio conectada al Mercadillo, a Publicado y al Resumen');

  // ── El ancho en pantallas grandes (v2.2.0, opcion A de la maqueta) ──
  // Lo que calcularia el navegador con el estilo de cada <col>, para una lista de `ancho` px.
  const anchosJs = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'anchos.js')).href);
  const leerFuente = (...p) => fs.readFileSync(path.join(__dirname, '..', 'public', ...p), 'utf8').replace(/\r\n/g, '\n');
  const pxCol = (e, ancho) => {
    if (typeof e.width === 'number') return e.width;
    const m = e.width.match(/^calc\((\d+)px \+ min\(var\(--extra, 0px\), (\d+)px\) \* ([\d.]+)\)$/);
    assert.ok(m, 'un ancho que el navegador entiende: ' + e.width);
    return Number(m[1]) + Math.min(ancho.extra, Number(m[2])) * Number(m[3]);
  };
  const medidas = (cols, fijar, ancho) => {   // la del furni (null) se queda con el resto
    const extra = anchosJs.sobraDe(ancho, anchosJs.anchoMinimo(cols));
    const px = anchosJs.estiloColumnas(cols, fijar).map((e) => (e ? pxCol(e, { extra }) : null));
    const resto = ancho - px.reduce((s, x) => s + (x || 0), 0);
    return px.map((x) => (x === null ? resto : x));
  };
  assert.deepEqual([1000, 1180, 1180.4, 1422, 1720].map(anchosJs.sobraDe), [0, 0, 0, 242, 540], 'hasta 1180 px no sobra nada');
  assert.deepEqual([[1310, 1260], [1320, 1260], [1400, 1260], [1400, 900]].map((x) => anchosJs.sobraDe(...x)), [0, 0, 80, 220], 'si las columnas piden mas de 1180 px, sobra lo que pasa de ellas y de un furni comodo (260 px)');
  assert.deepEqual([1300, 1260, 1259.9, 1156, 1155, 300].map((a) => anchosJs.escalonDe(a, [1260, 1156])), [0, 0, 1, 1, 2, 2]);
  const invJs = leerFuente('js', 'vistas', 'Inventario.js'), histJs = leerFuente('js', 'vistas', 'Historial.js');
  const invT = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'inventario.js')).href);
  // El Historial pulido: el total del dia cae bajo «Entró» y «Ganancia» tambien sin Keko ni Precio c/u,
  // y al furni le queda sitio (190 px completo; 220 con la ventana de 1000 px, 712 de lista).
  assert.deepEqual([...histJs.slice(histJs.indexOf("className: 'h-cuentas'"), histJs.indexOf('export function HistorialView')).matchAll(/cuenta\('([^']+)'|'dt', null, '([^']+)'/g)].map((x) => x[1] || x[2]),
    ['Vendiste', 'Costó', 'Entró', 'Comisión', 'Ganancia', 'Sniper', 'Manual', 'Mejor furni'], 'las cuentas de la franja, en el orden que pidio el dueño');
  // El encabezado del dia: su titulo ocupa hasta «Cant.» y, desde ahi, cada subtotal va bajo su columna; las c/u, vacias.
  const diaV = histJs.slice(histJs.indexOf('function encabezadoDia(d)'), histJs.indexOf('var visibles = '));
  assert.match(diaV, /var desde = columnas\.findIndex\(function \(c\) \{ return c\.clave === 'cant'; \}\)/);
  assert.deepEqual([...diaV.matchAll(/[\s{]([a-z]+): \[/g)].map((m) => m[1]), ['cant', 'costo', 'entro', 'gan', 'roi'], 'los cinco subtotales, sin las c/u');
  assert.ok(/columnas\.slice\(desde\)\.map/.test(diaV) && /d\.costo > 0 \? d\.ganancia \/ d\.costo : null/.test(diaV));
  for (const e of [0, 1, 2]) { const k = clavesDe('historial', e); assert.deepEqual(['cant', 'costo', 'entro', 'gan', 'roi'].filter((x) => !k.includes(x)), [], 'los subtotales se ven en cualquier ancho'); assert.ok(k.indexOf('cant') > k.indexOf('furni')); }
  assert.match(leerFuente('js', 'app.js'), /h\(HistorialView, \{[^}]*?tasa: tasa/, 'los globos en lingos usan la tasa de la cuenta');
  // ── El Inventario pulido (30-12-2026): core/inventario.js ──
  const loteI = (x) => ({ id: 1, furni_id: 5, nombre: 'Trono', cantidad: 1, origen_id: null, numero_ltd: null, pendiente: false, fuente: 'manual', instancia: null, fecha_compra: '2026-10-02', precio_lista: null, moneda_precio: null,
    publicado_en: null, publicado_por: null, vendido_en: null, vendido_por: null, comision_cr: null, comision_venta: null, comision_pagada_cr: null, ...x });
  const detI = (l, sniper, ocultas) => invT.detalleLote(l, sniper, ocultas).map((d) => [d.titulo, d.cr !== undefined && d.cr !== null ? d.cr : d.texto, d.nota || null]);
  assert.deepEqual(detI(loteI({ estado: 'comprado', fuente: 'sniper', instancia: 'Sniper-demo2' })), [['Comprado', '2 oct', 'del Sniper · Sniper-demo2']], 'en mano: solo de donde salio (lo demas esta en la fila)');
  assert.deepEqual(detI(loteI({ estado: 'comprado', fuente: 'excel', fecha_compra: null, origen_id: 7 })), [['Comprado', 'sin fecha', 'del Excel'], ['Viene del lote', 'Nº 7', null]]);
  const pubI = loteI({ estado: 'publicado', cantidad: 3, precio_lista: 150, precio_venta_cr: 150, moneda_precio: 'creditos', comision_cr: comH.calcularComision(150), publicado_en: new Date(2026, 9, 5, 9, 7).toISOString(), publicado_por: 'manual' });
  assert.deepEqual(detI(pubI), [['Comisión', 12, '4 c/u'], ['Publicado', '5 oct 09:07', 'por ti'], ['Comprado', '2 oct', 'a mano']], 'publicado: lo que entraria ya esta en la fila');
  const ocultasI = (p, e) => colJs.ocultasDe(p, colJs.columnasDe(p, e));
  assert.deepEqual([1, 2, 3].map((e) => detI({ ...pubI, precio_compra_cr: 100, margen: 0.46 }, null, ocultasI('publicado', e)).slice(0, -2)),
    [[['Costo c/u', 100, null], ['Comisión', 12, '4 c/u']], [['Costo c/u', 100, null], ['Comisión', 12, '4 c/u'], ['% ROI', '+46,0%', null]], [['Costo c/u', 100, null], ['Entraría total', 438, '146 c/u'], ['Comisión', 12, '4 c/u'], ['% ROI', '+46,0%', null]]],
    'con poco ancho, lo que salio de la fila (lo de todas sus unidades y, al lado, cada una)');
  assert.equal(438 + 12, 3 * 150, 'lo que te entraria mas la comision es el precio de lista');
  assert.deepEqual(detI({ ...pubI, cantidad: 1, precio_venta_cr: 450, moneda_precio: 'lingos', comision_cr: null, publicado_en: null, publicado_por: 'sniper' }, null, ocultasI('publicado', 3)).slice(0, 2),
    [['Entraría total', 450, null], ['Comisión', 'Sin comisión', null]], 'en lingos no hay comision');
  assert.deepEqual(detI({ ...pubI, publicado_en: null, publicado_por: 'sniper' })[1], ['Publicado', 'sin fecha', 'por el Sniper']);
  const venI = loteI({ estado: 'vendido', cantidad: 2, fuente: 'sniper', instancia: 'Sniper-demo2', costo_total_cr: 200, ganancia_cr: 92, precio_venta_cr: 146, precio_venta_real: 146, moneda_venta_real: 'creditos', comision_venta: 4, comision_pagada_cr: 4,
    publicado_en: new Date(2026, 9, 5, 9, 0).toISOString(), vendido_en: new Date(2026, 9, 7, 12, 0).toISOString(), fecha_venta: '2026-10-07', vendido_por: 'sniper' });
  assert.deepEqual(detI(venI, 'Sniper-demo2'), [['Comisión', 8, '4 c/u'], ['Tardó en venderse', '2 días', null], ['La registró', 'El Sniper', 'Sniper-demo2'], ['Comprado', '2 oct', 'del Sniper']], 'vendido: los datos del Historial, sin el numero de lote');
  assert.deepEqual(detI({ ...venI, precio_compra_cr: 100, margen: 0.46 }, null, ocultasI('vendido', 2)).map((d) => d.slice(0, 2)), [['Costo c/u', 100], ['Venta c/u', 150], ['Comisión', 8], ['Tardó en venderse', '2 días'], ['% ROI', '+46,0%'], ['La registró', 'El Sniper'], ['Comprado', '2 oct']]);
  assert.deepEqual(detI({ ...venI, cantidad: 1, comision_venta: null, comision_pagada_cr: null, publicado_en: null, vendido_por: 'manual' })[0], ['Comisión', 'Sin comisión', null], 'un tradeo');
  const cadI = (keko, cantidad) => ({ keko, cantidad });
  assert.deepEqual([null, []].map(invT.avisoCaducadas), [null, null]);
  assert.deepEqual(invT.avisoCaducadas([cadI('Demo4.8', 2), cadI('demo4.8', 1)]), { texto: '3 unidades caducadas', nota: 'en Demo4.8 · vuelven solas a Comprado cuando el Sniper las vea' });
  assert.deepEqual(invT.avisoCaducadas([cadI('Demo4.8', 1)]), { texto: '1 unidad caducada', nota: 'en Demo4.8 · vuelve sola a Comprado cuando el Sniper la vea' });
  assert.deepEqual(invT.avisoCaducadas([cadI(null, 1)]).nota, 'sin keko · retírala aquí', 'lo que esta sin keko no vuelve solo');
  assert.deepEqual(invT.avisoCaducadas([cadI('Sol_Demo', 1), cadI(null, 1), cadI('Demo4.8', 1)]), { texto: '3 unidades caducadas', nota: 'en Sol_Demo, Demo4.8 y sin keko · las de un Sniper vuelven solas a Comprado; las otras, retíralas aquí' });
  const ahoraI = new Date(2026, 9, 10, 15).getTime(), manoI = (fecha_compra, pendiente = false) => loteI({ estado: 'comprado', fecha_compra, pendiente });
  assert.deepEqual(invT.diasDeGrupo([manoI('2026-10-10'), manoI('2026-10-01'), manoI(null), manoI('2026-01-01', true)], ahoraI), { viejo: 9, nuevo: 0 }, 'sin lo que falta por revisar ni lo que no tiene fecha');
  assert.equal(invT.diasDeGrupo([manoI(null), manoI('2026-01-01', true)], ahoraI), null);
  assert.deepEqual([0, 1, 2, 1200].map(invT.textoDias), ['hoy', '1 día', '2 días', '1.200 días']);
  const totI = [{ estado: 'comprado', cantidad: 2, costo_total_cr: '30' }, { estado: 'comprado', cantidad: 1, costo_total_cr: 12 }, { ...pubI, ganancia_cr: 38 }, venI];
  assert.deepEqual(['comprado', 'publicado', 'vendido'].map((p) => invT.totalPestana(totI, p)), [{ unidades: 3, dinero: 42, verbo: 'te costaron' }, { unidades: 3, dinero: 38, verbo: 'ganarías' }, { unidades: 2, dinero: 92, verbo: 'ganaste' }]);
  // La vista: la barra fija y la cabecera.
  assert.match(invJs, /createPortal\(h\('div', \{ className: 'iv-cab' \}[\s\S]*?'Venta'\)[\s\S]*?'Compra'\)\), hueco\)/, '«Venta» y «+ Compra», en la cabecera de la app');
  assert.doesNotMatch(invJs, /'Estado'|'Margen'|\/ 50\b/, 'sin la columna «Estado», «Margen» es «% ROI» y los lingos usan la tasa de la cuenta');
  const cssI = leerFuente('css', 'styles.css');
  assert.match(cssI, /\.iv-barra\{position:sticky;top:-24px/);
  assert.match(cssI, /\.iv \.bk-cab\{top:calc\(var\(--alto-barra\) - 24px\)\}/, 'la cabecera del keko se fija debajo de la barra');
  assert.match(cssI, /\.iv \.bk-lista \.bk-cuerpo \.tabla:not\(\.sub\) thead th\{top:calc\(var\(--alto-barra\) \+ 38px\)\}/, 'y los titulos, debajo de ella');
  ok('Inventario pulido: el detalle con solo lo que la fila no dice a ese ancho, el aviso de lo caducado (lo que esta sin keko no vuelve solo), los dias en mano y los totales de cada pestaña; la barra fija; en el Historial, los subtotales del dia bajo su columna');
  // Ventana por ventana, de 1000 a 1920 px (con y sin barra de desplazamiento): ninguna tabla se desliza
  // de lado, ninguna columna se encoge y al furni le queda sitio.
  const conNumero = (x) => ['comprado', 'publicado', 'vendido'].includes(x);
  const listaDe = (ventana, barra) => Math.min(1720, ventana - 240 - 48 - 2 - (barra ? 13 : 0));
  const escalonesU = {};
  for (const x of TABLAS_U) {
    const minimos = colJs.minimosDe(x); escalonesU[x] = {};
    assert.deepEqual([minimos.length, [...minimos].sort((a, b) => b - a)], [colJs.ultimoEscalon(x), minimos], x + ': cada escalon pide menos que el anterior');
    for (let ventana = 1000; ventana <= 1920; ventana += 5) for (const barra of [false, true]) {
      const lista = listaDe(ventana, barra), e = anchosJs.escalonDe(lista, minimos), donde = `${x} a ${ventana} px${barra ? ' con barra' : ''}`;
      escalonesU[x][ventana + (barra ? 'b' : '')] = e;
      for (const manual of x === 'mercadillo' ? [false, true] : [false]) {
        const cols = colJs.columnasDe(x, e, manual), m = medidas(colJs.anchosDe(cols), conNumero(x), lista), f = cols.findIndex((c) => c.clave === 'furni');
        assert.ok(Math.abs(m.reduce((s, y) => s + y, 0) - lista) < 0.01, donde + ': llena la lista, sin deslizar');
        assert.ok(m[f] >= (e === minimos.length ? 145 : 200), `${donde}: al furni le quedan ${m[f]} px`);
        cols.forEach((c, i) => { if (c.ancho) assert.ok(m[i] >= c.ancho, donde + ': ' + c.titulo + ' no se encoge'); });
      }
    }
  }
  // Los cortes que aprobo el dueño: todas las columnas desde ~1.560 px; en su MacBook (1.470) sale Costo c/u de lo publicado; a 1.350, tambien % ROI; a 1.000, las justas.
  const cortesU = (x) => ['1565b', '1470', '1470b', '1350', '1350b', '1000', '1000b'].map((v) => escalonesU[x][v]);
  assert.deepEqual(Object.fromEntries(TABLAS_U.map((x) => [x, cortesU(x)])), { mercadillo: [0, 1, 1, 2, 2, 3, 3], comprado: [0, 0, 0, 0, 0, 1, 1], publicado: [0, 1, 1, 2, 2, 3, 3], vendido: [0, 0, 0, 1, 1, 2, 2],
    por_asignar: [0, 0, 0, 1, 1, 1, 1], historial: [0, 0, 0, 1, 1, 2, 2] });
  // El reparto de lo que sobra, con todas las columnas que caben a partir de 1180 px.
  const tablasA = TABLAS_U.map((x) => [x, colJs.anchosDe(colJs.columnasDe(x, colJs.minimosDe(x)[0] > 1180 ? 1 : 0)), conNumero(x)])
    .concat([['mercadillo manual', colJs.anchosDe(colJs.columnasDe('mercadillo', 1, true)), false]]);
  const anS = tablasA[0][1], anM = tablasA[6][1];
  for (const [nombre, cols, fijar] of tablasA) {
    const furniI = cols.indexOf(null), ult = cols.length - 1;
    const base = medidas(cols, fijar, 1180);
    cols.forEach((x, i) => { if (x) assert.equal(base[i], x, nombre + ': con 1180 px, los anchos de siempre'); });
    assert.deepEqual(medidas(cols, fijar, 1040).filter((x, i) => i !== furniI), cols.filter(Boolean), nombre + ': con menos, tambien');
    let antes = base;
    for (const ancho of [1182, 1300, 1422, 1632, 1720, 1872, 1960]) {
      const m = medidas(cols, fijar, ancho);
      assert.equal(m[ult], cols[ult], nombre + ': la columna de los botones no crece');
      if (fijar) assert.equal(m[0], cols[0], nombre + ': la del numero de lote tampoco');
      m.forEach((x, i) => { assert.ok(x >= antes[i] - 0.05, nombre + ': ninguna columna encoge al agrandar la ventana'); if (i !== furniI) assert.ok(x <= cols[i] * 1.9 + 0.1, nombre + ': como mucho, el 90 % mas'); });
      antes = m;
    }
    const m = medidas(cols, fijar, 1422);
    const sobra = anchosJs.sobraDe(1422, anchosJs.anchoMinimo(cols));
    assert.ok(sobra > 0 && Math.abs((m[furniI] - base[furniI]) - (242 - sobra * 0.72)) < 0.2, nombre + ': de lo que sobra, el 72 % para los numeros y el resto para el furni');
  }
  // Los bloques manuales y los de Sniper, alineados tambien al crecer (los mismos bordes).
  const bordes = (m) => m.slice(0, 7).map(((t) => (x) => (t += x))(0));
  for (const ancho of [1180, 1300, 1422, 1777, 1960]) {
    const a = bordes(medidas(anS, false, ancho)), b = bordes(medidas(anM, false, ancho));
    a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 0.05, 'Mercadillo: manual y Sniper con el mismo borde en la columna ' + i + ' a ' + ancho + ' px'));
  }
  // La estructura: el contenido llena la pantalla y las tarjetas se ponen de a dos cuando caben.
  const cssA = leerFuente('css', 'styles.css');
  const topes = [cssA.match(/\n\.contenedor\{max-width:(\d+)px;margin:0 auto;width:100%\}/), cssA.match(/\n\.sidebar\.collapsed~\.main-area \.contenedor\{max-width:(\d+)px\}/)].map((m) => Number(m[1]));
  assert.deepEqual(topes, [1720, 1960], 'sin margenes en cualquier pantalla de hasta 1920 px, con el menu o sin el');
  assert.ok(topes[0] + 48 + 240 >= 1920 && topes[1] + 48 >= 1920);
  assert.ok(!/\.main-content\{[^}]*(container|transform|contain:)/.test(cssA), 'el contenido no encierra las ventanas (position:fixed)');
  const deADos = (clase, ancho) => {
    const m = cssA.match(new RegExp('\\.' + clase + '\\{display:grid;grid-template-columns:repeat\\(auto-fit,minmax\\(min\\(100%,max\\((\\d+)px,50% - (\\d+)px\\)\\),1fr\\)\\);gap:(?:\\d+px )?(\\d+)px'));
    assert.ok(m, 'la rejilla .' + clase);
    const min = Math.min(ancho, Math.max(Number(m[1]), ancho / 2 - Number(m[2])));
    return Math.floor((ancho + Number(m[3])) / (min + Number(m[3])));
  };
  for (const clase of ['aud-rejilla', 'aj-par']) {
    assert.deepEqual([706, 1072, 1182, 1359, 1360, 1422, 1632, 1720, 1960].map((x) => deADos(clase, x)), [1, 1, 1, 1, 2, 2, 2, 2, 2], '.' + clase + ': dos desde 1360 px, nunca tres');
  }
  const audA = leerFuente('js', 'vistas', 'Auditoria.js'), ajA = leerFuente('js', 'vistas', 'Ajustes.js'), bkA = leerFuente('js', 'componentes', 'BloquesKeko.js');
  assert.ok(audA.includes("h('div', { className: 'aud-rejilla' }, lista.map(dibujar || Fila))") && /className: 'aud-rejilla'[^\n]*noReg\.map\(Fila\)/.test(audA), 'la Auditoria usa la rejilla en cada seccion y en los no registrados');
  const par = ajA.slice(ajA.indexOf("className: 'aj-par'"), ajA.indexOf('eliminando ? h(EliminarTokensModal'));
  assert.ok(par.includes("'Conexión con SniperMercadillo'") && par.includes("}, 'Kekos')"), 'Ajustes: Conexion y Kekos, lado a lado');
  // El widget del iPhone al lado de Notificaciones, para todos (v2.3.1); abajo quedan tres tarjetas.
  assert.match(ajA, /h\('div', \{ className: 'aj-par' \},\n\s+h\(TarjetaWidget, [^\n]+\n\s+h\(Notificaciones, [^\n]+\),\n/, 'Ajustes: Widget y Notificaciones, lado a lado, sin condiciones');
  assert.deepEqual([(ajA.match(/className: 'aj-par'/g) || []).length, (ajA.match(/h\(Notificaciones,/g) || []).length], [2, 1]);
  assert.equal((invJs.match(/h\(Columnas, \{ anchos: [^}]*, fijarPrimera: true \}\)/g) || []).length, 2, 'la tabla de los lotes de un furni reparte igual que la de afuera');
  assert.equal((invJs.match(/h\(Columnas,/g) || []).length, 3, 'las dos del furni y la de «Por asignar»');
  assert.match(bkA, /new ResizeObserver\(function \(\) \{ if \(!cuadro\) cuadro = requestAnimationFrame\(medir\); \}\)/, 'medir en el cuadro siguiente: si no, «ResizeObserver loop» enciende el boton rojo');
  assert.match(bkA, /setProperty\('--extra', sobraDe\(medido, minimos\[escalonDe\(medido, minimos\)\]\) \+ 'px'\)/);
  assert.ok(!/overflow-x:auto/.test(cssA.match(/\.bk-cuerpo\{[^}]*\}/)[0]) && /\.bk-lista \.tabla,\.pa-tabla\{table-layout:fixed\}/.test(cssA), 'los anchos son fijos: los bloques quedan alineados y nada se desliza de lado');
  assert.ok(/\.tabla td\.cu\{color:var\(--text2\)\}/.test(cssA) && /\.tabla td\.total\{font-weight:600\}/.test(cssA), 'lo c/u en gris y los totales con mas peso');
  ok('ancho de la pantalla: de 1000 a 1920 px ninguna tabla se desliza de lado, las columnas salen donde se acordo y al furni le queda sitio; con mas de 1180 px, lo que sobra se reparte entre las columnas (los botones y el numero de lote no crecen, manual y Sniper siguen alineados); Auditoria y Ajustes de a dos desde 1360 px');

  // ── El widget del iPhone (v2.3.1: para todos) ──
  const RAIZ_WID = path.join(__dirname, '..');
  const wid = await import(pathToFileURL(path.join(RAIZ_WID, 'public', 'js', 'core', 'widget.js')).href);
  const conexWid = datosParaSniper({ url: 'https://ejemplo.supabase.co', anonKey: 'sb_publishable_ejemplo' });
  assert.deepEqual(wid.datosDelWidget(conexWid, 'hbw_x').map((d) => [d.nombre, d.valor]),
    [['Dirección del proyecto', 'https://ejemplo.supabase.co'], ['Clave pública', 'sb_publishable_ejemplo'], ['Token del widget', 'hbw_x']], 'los nombres y el orden que pide el widget');
  assert.deepEqual(wid.datosDelWidget(datosParaSniper({ url: 'local', anonKey: 'local' }), 'hbw_x').map((d) => d.nombre), ['Token del widget']);
  assert.deepEqual(wid.datosDelWidget(null, 'hbw_x').length, 1);
  const zonaWid = process.env.TZ;
  try {
    process.env.TZ = 'America/Bogota';
    const tWid = (x) => wid.estadoToken({ creado_en: '2026-12-25T02:30:00Z', ultimo_uso: null, revocado: false, ...x }, Date.now());
    assert.deepEqual(tWid({}), { texto: 'Todavía no lo ha usado', vivo: false, creado: tWid({}).creado });
    assert.match(tWid({}).creado, /^creado el 24 /, 'el dia local, no el de la base (UTC)');
    assert.deepEqual([tWid({ ultimo_uso: new Date(Date.now() - 6 * 60000).toISOString() }), tWid({ ultimo_uso: new Date(Date.now() - 23 * 3600000).toISOString() }), tWid({ ultimo_uso: new Date(Date.now() - 72 * 3600000).toISOString() })].map((x) => [x.texto, x.vivo]),
      [['Leyó tu resumen hace 6 min', true], ['Leyó tu resumen hace 23 h', true], ['Leyó tu resumen hace 3 d', false]]);
    assert.deepEqual([tWid({ revocado: true, ultimo_uso: new Date().toISOString() })].map((x) => [x.texto, x.vivo]), [['Ya no puede leer nada', false]]);
  } finally { if (zonaWid === undefined) delete process.env.TZ; else process.env.TZ = zonaWid; }
  assert.deepEqual([wid.esperandoUso(null), wid.esperandoUso([{ ultimo_uso: 'x' }]), wid.esperandoUso([{ ultimo_uso: null, revocado: true }]), wid.esperandoUso([{ ultimo_uso: 'x' }, { ultimo_uso: null }])], [false, false, false, true]);
  // Que muestra la tarjeta a cada uno. Quien tenga tokens siempre los ve, para poder revocarlos.
  const otraWid = datosParaSniper({ url: 'https://supabase.mi-dominio.com', anonKey: 'x' }); const baseWid = { disponible: true, tokens: [] }; const conTokWid = { disponible: true, tokens: [{ revocado: true }] };
  assert.deepEqual([[null, conexWid], [baseWid, null], [{ fallo: true }, conexWid], [{ disponible: false, tokens: [] }, conexWid], [baseWid, conexWid], [conTokWid, conexWid], [baseWid, otraWid], [conTokWid, otraWid], [conTokWid, { ...conexWid, demo: true }]].map((x) => wid.estadoTarjeta(...x)),
    ['cargando', 'cargando', 'fallo', 'sin_migracion', 'sin_tokens', 'en_uso', 'incompatible', 'en_uso', 'demo']);
  // Las dos migraciones opcionales: que copia el asistente y a quien se le avisa que hay un widget nuevo.
  assert.deepEqual(wid.MIGRACIONES_WIDGET, OPCIONALES.map((o) => o.archivo), 'las mismas que conoce el servidor');
  const vivoTok = [{ revocado: false }], sin27 = { disponible: true, periodos: false, tokens: [] }, con27 = { disponible: true, periodos: true, tokens: [] };
  assert.deepEqual([null, { fallo: true }, { disponible: false, periodos: false, tokens: [] }, sin27, con27].map((x) => wid.migracionesQueFaltan(x).length), [0, 0, 2, 1, 0]);
  assert.deepEqual(wid.migracionesQueFaltan(sin27), [OPCIONALES[1].archivo], 'a quien ya tiene la primera, solo la segunda');
  assert.deepEqual([wid.estadoTarjeta(sin27, conexWid), wid.estadoTarjeta(con27, conexWid), wid.estadoTarjeta({ ...sin27, tokens: vivoTok }, conexWid)], ['sin_migracion', 'sin_tokens', 'en_uso']);
  assert.deepEqual([null, { fallo: true }, sin27, { ...sin27, tokens: vivoTok }, { ...con27, tokens: vivoTok }, { ...sin27, tokens: [{ revocado: true }] }, { disponible: false, periodos: false, tokens: [] }].map(wid.hayNovedad), [false, false, false, true, false, false, false], 'el aviso, solo a quien ya lo usa y le falta la segunda');
  // La direccion del QR: el contrato con HabboInventario.js (1.1.0 en adelante). Cada valor, codificado.
  assert.equal(wid.direccionQR(conexWid, 'hbw_a-b_c'), 'scriptable:///run/HabboInventario?url=ejemplo.supabase.co&clave=sb_publishable_ejemplo&token=hbw_a-b_c');
  assert.equal(wid.direccionQR({ url_proyecto: 'https://Ejemplo.supabase.co/', clave_publica: 'a+b/c=&d#e' }, 'x y&token=z'), 'scriptable:///run/HabboInventario?url=ejemplo.supabase.co&clave=a%2Bb%2Fc%3D%26d%23e&token=x%20y%26token%3Dz');
  assert.deepEqual([[conexWid, ''], [conexWid, null], [otraWid, 't'], [{ ...conexWid, clave_publica: null }, 't'], [null, 't'], [{ url_proyecto: 'https://malo.com/x.supabase.co', clave_publica: 'c' }, 't'], [{ url_proyecto: 'http://ejemplo.supabase.co', clave_publica: 'c' }, 't']].map((x) => wid.direccionQR(...x)), Array(7).fill(null), 'sin los tres datos, o con otra pagina, no hay codigo');
  const tarjetaWid = leerFuente('js', 'componentes', 'TarjetaWidget.js'), modalWid = leerFuente('js', 'modales', 'WidgetModal.js'), dibujoWid = leerFuente('js', 'componentes', 'CodigoQR.js'), qrFuente = leerFuente('js', 'core', 'qr.js');
  assert.ok(modalWid.includes('if (ok) props.onAviso(aviso); else props.onError('), 'no dice «copiado» si no se copio: el token no se vuelve a mostrar');
  for (const [n, f] of [['TarjetaWidget', tarjetaWid], ['WidgetModal', modalWid], ['CodigoQR', dibujoWid], ['qr', qrFuente]]) assert.ok(!/localStorage|sessionStorage|console\.|registrarError|fetch\(|document\.title|history\./.test(f), n + ': ni el token ni su codigo se guardan, se registran o se envian');
  assert.deepEqual([...modalWid.matchAll(/API\.(get|post|put|del|intentar)\(([^)]*)\)/g)].filter((m) => /nuevo|token['"]?\s*:|direccion/.test(m[2])).map((m) => m[0]), [], 'el asistente no devuelve el token al servidor');
  assert.ok(/visible \? [^\n]*texto: direccion,/.test(modalWid) && /tapado[^\n]*texto: GUIA_SCRIPT/.test(modalWid), 'tapado se dibuja el codigo de la guia, no el del token');
  assert.ok(/hayNovedad\(props\.widget\) \? h\('div'/.test(tarjetaWid) && /actualizar: asistente === 'actualizar'/.test(tarjetaWid), 'la tarjeta avisa y abre el recorrido corto');
  assert.ok(/var PASOS_ACTUALIZAR = \['Script', 'Supabase'\]/.test(modalWid), 'la base, al final: es lo que la app puede comprobar');
  assert.ok(/Promise\.all\(porInstalar\.map\([^\n]*API\.get\('\/api\/instalacion\/sql\/' \+ m\)/.test(modalWid), 'copia de una vez todo lo que falta');
  ok('widget del iPhone (tarjeta): que muestra a cada usuario, a quien le falta una de sus migraciones y a quien se le avisa que hay un widget nuevo, los tres datos en su orden, que leyo y cuando con el dia local; la direccion del codigo QR lleva cada valor codificado y no sale sin los tres o con otra pagina; el token no se guarda ni se envia');

  // ── El codigo QR (core/qr.js): se vuelve a leer cuadro a cuadro, con otro camino ──
  const qr = await import(pathToFileURL(path.join(RAIZ_WID, 'public', 'js', 'core', 'qr.js')).href);
  function leerQR(m) {
    const n = m.length, v = (n - 17) / 4; const b = (x, y) => (m[y][x] ? 1 : 0); const zona = (x, y, x0, y0, l) => x >= x0 && x < x0 + l && y >= y0 && y < y0 + l;
    for (const [x0, y0] of [[0, 0], [n - 7, 0], [0, n - 7]]) for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) assert.equal(b(x0 + x, y0 + y), (x % 6 === 0 || y % 6 === 0 || (x > 1 && x < 5 && y > 1 && y < 5)) ? 1 : 0, 'las esquinas');
    // El formato, en sus dos copias, y la mascara
    let f1 = 0, f2 = 0; for (const [x, y] of [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]].reverse()) f1 = f1 * 2 + b(x, y);
    for (let i = 14; i >= 0; i--) f2 = f2 * 2 + (i < 8 ? b(n - 1 - i, 8) : b(8, n - 15 + i));
    assert.equal(f1, f2, 'las dos copias del formato'); const f = f1 ^ 0x5412; assert.equal(f >> 13, 1, 'correccion L'); const mascara = (f >> 10) & 7;
    let r = f; for (let i = 14; i >= 10; i--) if ((r >> i) & 1) r ^= 0x537 << (i - 10); assert.equal(r, 0, 'el formato cuadra');
    if (v >= 7) { let g = 0, h2 = 0; for (let i = 17; i >= 0; i--) { g = g * 2 + b(n - 11 + i % 3, i / 3 | 0); h2 = h2 * 2 + b(i / 3 | 0, n - 11 + i % 3); } let q = g; for (let i = 17; i >= 12; i--) if ((q >> i) & 1) q ^= 0x1F25 << (i - 12); assert.deepEqual([g >> 12, h2, q], [v, g, 0], 'la version, en sus dos copias'); }
    const negra = (x, y) => [(x + y) % 2, y % 2, x % 3, (x + y) % 3, ((x / 3 | 0) + (y / 2 | 0)) % 2, (x * y) % 2 + (x * y) % 3, ((x * y) % 2 + (x * y) % 3) % 2, ((x + y) % 2 + (x * y) % 3) % 2][mascara] === 0;
    const centros = v === 1 ? [] : ({ 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50], 11: [6, 30, 54], 12: [6, 32, 58], 13: [6, 34, 62], 14: [6, 26, 46, 66] })[v];
    const cuadros = centros.flatMap((x) => centros.map((y) => [x, y])).filter(([x, y]) => !((x === 6 && y === 6) || (x === 6 && y === n - 7) || (x === n - 7 && y === 6)));
    const reservado = (x, y) => zona(x, y, 0, 0, 9) || zona(x, y, n - 8, 0, 9) || zona(x, y, 0, n - 8, 9) || x === 6 || y === 6 || cuadros.some(([cx, cy]) => zona(x, y, cx - 2, cy - 2, 5)) || (v >= 7 && ((x >= n - 11 && y < 6) || (y >= n - 11 && x < 6)));
    const bits = []; let sube = true; for (let c = n - 1; c > 0; c -= 2) { if (c === 6) c--; for (let i = 0; i < n; i++) for (const x of [c, c - 1]) { const y = sube ? n - 1 - i : i; if (!reservado(x, y)) bits.push(b(x, y) ^ (negra(x, y) ? 1 : 0)); } sube = !sube; }
    const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    // Los bloques de la norma (correccion L): [bytes de correccion, bloques], y que cada uno cuadre
    const [ec, nb] = { 1: [7, 1], 2: [10, 1], 3: [15, 1], 4: [20, 1], 5: [26, 1], 6: [18, 2], 7: [20, 2], 8: [24, 2], 9: [30, 2], 10: [18, 4], 11: [20, 4], 12: [24, 4], 13: [26, 4], 14: [30, 4] }[v];
    const total = bytes.length, corto = Math.floor(total / nb), cortos = nb - total % nb; const bl = Array.from({ length: nb }, () => []); let k = 0;
    for (let i = 0; i <= corto - ec; i++) for (let j = 0; j < nb; j++) if (i < corto - ec || j >= cortos) bl[j].push(bytes[k++]); const utiles = bl.map((x) => x.slice()); for (let i = 0; i < ec; i++) for (let j = 0; j < nb; j++) bl[j].push(bytes[k++]);
    const exp = [1]; for (let i = 1; i < 255; i++) exp.push(exp[i - 1] * 2 ^ (exp[i - 1] > 127 ? 0x11D : 0)); const log = Object.fromEntries(exp.map((x, i) => [x, i]));
    for (const x of bl) for (let s = 0; s < ec; s++) assert.equal(x.reduce((a, c) => (a ? exp[(log[a] + s) % 255] : 0) ^ c, 0), 0, 'la correccion de errores cuadra');
    const util = utiles.flat().map((x) => x.toString(2).padStart(8, '0')).join(''); assert.equal(util.slice(0, 4), '0100', 'modo byte'); const lb = v < 10 ? 8 : 16, largo = parseInt(util.slice(4, 4 + lb), 2);
    return Buffer.from(Array.from({ length: largo }, (_, i) => parseInt(util.slice(4 + lb + i * 8, 12 + lb + i * 8), 2))).toString('utf8');
  }
  const largosQR = [1, 17, 18, 32, 53, 78, 106, 134, 154, 155, 192, 193, 230, 231, 271, 321, 367, 425, 458]; const versionesQR = new Set();
  for (const l of largosQR) { const t = Array.from({ length: l }, (_, i) => 'aZ09-_.%&=?/:'[(i * 7 + l) % 13]).join(''); const m = qr.matrizQR(t); versionesQR.add((m.length - 17) / 4); assert.equal(leerQR(m), t, l + ' letras'); }
  assert.deepEqual([...versionesQR], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14], 'todas las versiones que puede necesitar'); assert.equal(leerQR(qr.matrizQR('ñandú 😀')), 'ñandú 😀');
  assert.equal(qr.matrizQR('x'.repeat(2953)).length, 177); assert.throws(() => qr.matrizQR('x'.repeat(2954)), /no cabe/);
  const pocoQR = qr.matrizQR('scriptable'); const pintado = pocoQR.map((f) => f.map(() => 0)); for (const [, x, y, a, z] of qr.trazoQR(pocoQR).matchAll(/M(\d+) (\d+)h(\d+)v1H(\d+)z/g)) { assert.equal(x, z); for (let i = 0; i < a; i++) pintado[y][Number(x) + i]++; }
  assert.deepEqual(pintado, pocoQR.map((f) => f.map(Number)), 'el dibujo pinta cada cuadro negro una vez y ninguno blanco');
  // Con la clave clasica (JWT, 208 letras) el codigo es mas largo: tambien cabe y se lee.
  const jwtWid = 'eyJ' + 'a'.repeat(200) + '.b.c'; const largaWid = wid.direccionQR({ url_proyecto: 'https://abcdefghijklmnopqrst.supabase.co', clave_publica: jwtWid }, 'hbw_' + 'T'.repeat(43)); assert.equal(leerQR(qr.matrizQR(largaWid)), largaWid);
  ok(`codigo QR (core/qr.js): ${largosQR.length + 2} textos de 1 a 458 bytes, en las versiones 1 a 14, vuelven a leerse iguales con otro lector (esquinas, formato, mascara, correccion de errores); el dibujo pinta cada cuadro una vez`);

  // ── El script del widget (scripts/widget/HabboInventario.js), en un Scriptable simulado ──
  const { simular } = require('./widget/simulador'); const rutaWid = path.join(__dirname, 'widget', 'HabboInventario.js'); const textoWid = fs.readFileSync(rutaWid, 'utf8');
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(rutaWid)).digest('hex'), '0e60680ce9eec69b5d7f7221b79d7f32ee62267c2eb537bb55760f85d1d482b8', 'el script va tal cual se probo en un iPhone: si cambia, sube su VERSION, pruebalo alli y actualiza esta huella');
  assert.match(fs.readFileSync(path.join(RAIZ_WID, '.gitattributes'), 'utf8'), /^scripts\/widget\/HabboInventario\.js -text$/m, 'git no le toca los saltos de linea');
  assert.ok(paquete.build.files.includes('scripts/widget/HabboInventario.js') && !paquete.build.files.some((f) => /simulador|scripts\/widget\/\*/.test(f)), 'va en el instalador (se copia desde un Mac); el simulador, no');
  const ID_WID = 'habbo-inventario-publico.', TOK_WID = 'hbw_' + 'x'.repeat(43), CLA_WID = 'sb_publishable_' + 'k'.repeat(31), URL_WID = 'https://proyectodeprueba.supabase.co';
  const kekoWid = (nombre, g) => ({ nombre, origen: 'sniper', ultimo_contacto: '2026-12-25T00:13:00Z', en_mano: { unidades: 1, costo: 5 }, publicado: { unidades: 2, costo: 9 }, hoy: { ganancia: g, ventas: 1 }, d7: { ganancia: g * 2, ventas: 2 }, d30: { ganancia: g * 3, ventas: 3 }, todo: { ganancia: g * 100, ventas: 9 } });
  const cifraWid = (ganancia, ventas, variacion = null) => ({ ganancia, margen: ventas ? 0.246 : null, ventas, unidades: ventas, variacion });
  const resumenWid = { v: 1, calculado_en: '2026-12-25T00:25:00Z', zona: 'America/Bogota', tasa: 50, capital: { total: 1234.5, revisar: { costo: 34.5, unidades: 1, lotes: 1 }, mano: { costo: 400, unidades: 4, lotes: 2 }, publicado: { costo: 800, unidades: 5, lotes: 3 } }, por_cobrar: { ganancia: 4252 },
    realizado: { hoy: cifraWid(765, 2), ayer: cifraWid(-320, 1), d7: cifraWid(1100, 9, { tipo: 'baja', valor: -0.055 }), d30: cifraWid(2526, 78, { tipo: 'sube', valor: 0.182 }), todo: cifraWid(91234, 1200) },
    por_dia: Array.from({ length: 30 }, (_, i) => ({ dia: `2026-1${i < 5 ? '1' : '2'}-${String(i < 5 ? 26 + i : i - 4).padStart(2, '0')}`, ganancia: i === 28 ? -320 : i * 7 })), historia: Array.from({ length: 41 }, (_, i) => ({ dia: '2026-06-12', ganancia: 100 + i })),
    caducan_hoy: { ofertas: 1 }, caducadas: { unidades: 0 }, por_asignar: 0, snipers: [{ nombre: 'S', ultimo_contacto: '2026-12-25T00:13:00Z' }], kekos: [kekoWid('Sol_Demo', 12), kekoWid('-DemoNoche', 3)] };
  const redWid = (supa) => async (p) => (p.url.includes('supabase.co') ? supa || { estado: 200, json: resumenWid } : p.url.includes('/api/') ? { estado: 200, json: { name: 'x', online: true } } : { estado: 404 });
  const abreWid = (o) => simular(rutaWid, { ahora: '2026-12-25T00:30:00Z', red: redWid(o.supa), ...o }); const tresWid = (m) => ['url', 'clave', 'token'].map((k) => m.llavero.get(ID_WID + k));
  // Del codigo dibujado por la app a los tres datos guardados en el iPhone.
  const conexQR = { url_proyecto: URL_WID, clave_publica: CLA_WID }; const leidoWid = leerQR(qr.matrizQR(wid.direccionQR(conexQR, TOK_WID))); const abiertoWid = new URL(leidoWid);
  assert.deepEqual([abiertoWid.protocol, abiertoWid.pathname], ['scriptable:', '/run/' + wid.NOMBRE_SCRIPT]); const paramWid = Object.fromEntries(abiertoWid.searchParams);
  let mWid = await abreWid({ parametros: paramWid, respuestas: [0] }); assert.deepEqual(tresWid(mWid), [URL_WID, CLA_WID, TOK_WID]); assert.equal(mWid.avisos.length, 1); assert.ok(mWid.avisos[0].mensaje.includes('proyectodeprueba.supabase.co') && !mWid.avisos[0].mensaje.includes(TOK_WID)); assert.deepEqual(mWid.botones(mWid.presentado).map((x) => x.id), ['periodo:hoy', 'periodo:d7', 'periodo:d30', 'periodo:todo']);
  const supaWid = mWid.peticiones.filter((p) => p.url.startsWith(URL_WID)), restoWid = mWid.peticiones.filter((p) => !p.url.startsWith(URL_WID)); assert.deepEqual([supaWid.length, supaWid[0].method, supaWid[0].url], [1, 'POST', URL_WID + '/rest/v1/rpc/resumen_widget']);
  assert.ok(restoWid.length && restoWid.every((p) => /^https:\/\/www\.habbo\.es\/(api\/public\/users\?name=|habbo-imaging\/avatarimage\?)/.test(p.url) && !p.body && !JSON.stringify(p).includes(TOK_WID) && !JSON.stringify(p).includes(CLA_WID)), 'a Habbo.es solo va el nombre del keko');
  assert.ok(![...mWid.archivos].some(([k, x]) => (k + JSON.stringify(x)).includes(TOK_WID)) && !mWid.registro.join().includes(TOK_WID), 'el token, solo en el llavero');
  mWid = await abreWid({ parametros: paramWid, respuestas: [-1] }); assert.deepEqual([mWid.llavero.size, mWid.peticiones.length], [0, 0], 'cancelar no guarda nada');
  const llaveroWid = { [ID_WID + 'url']: 'https://otro.supabase.co', [ID_WID + 'clave']: CLA_WID, [ID_WID + 'token']: 'hbw_' + 'v'.repeat(43) };
  for (const p of [{ url: paramWid.url }, { url: '', clave: '', token: '' }, { ...paramWid, url: 'https://malo.com' }, { ...paramWid, clave: 'sb_secret_abc' }]) { mWid = await abreWid({ parametros: p, llavero: llaveroWid, respuestas: [0] }); assert.equal(mWid.avisos[0].titulo, 'Este código no sirve'); assert.deepEqual([tresWid(mWid), mWid.peticiones.length], [Object.values(llaveroWid), 0]); }
  // Cada fallo dice que pasa, y la guia lo explica.
  const guiaWid = fs.readFileSync(path.join(RAIZ_WID, 'docs', 'WIDGET-IPHONE.md'), 'utf8');
  for (const [supa, texto] of [[{ estado: 401, json: { code: 'PT401' } }, 'El token no es válido o se revocó'], [{ estado: 401, json: {} }, 'La clave pública no es válida'], [{ estado: 404, json: {} }, 'Falta la función resumen_widget en Supabase'], [{ estado: 400, json: { code: 'PT400' } }, 'Supabase no reconoció tu zona horaria'], [{ estado: 500, json: {} }, 'Supabase no respondió'], [{ sinRed: true }, 'Sin conexión por ahora'], [{ estado: 200, json: { ...resumenWid, v: 2 } }, 'La app envió un formato distinto']]) {
    mWid = await abreWid({ supa, llavero: llaveroWid, tamaño: 'large' }); assert.ok(mWid.textos(mWid.widget).includes(texto), texto); assert.ok(guiaWid.includes('«' + texto + '»'), 'la guia explica «' + texto + '»');
  }
  for (const texto of ['Falta conectar tu app', 'Usa el tamaño grande', 'Perfiles ocultos', 'Este código no sirve']) assert.ok(textoWid.includes(texto) && guiaWid.includes('«' + texto + '»'), texto);
  // ── Los botones de periodo (1.2.0): cambian la cifra, la frase y los kekos, y el iPhone recuerda el ultimo ──
  const memWid = new Map(); const veWid = async (o) => { const m = await abreWid({ llavero: llaveroWid, tamaño: 'large', archivos: memWid, ...o }); return { m, t: m.textos(m.widget), b: m.botones(m.widget), supa: m.peticiones.filter((p) => p.url.includes('supabase.co')).length }; };
  const marcadoWid = (v) => v.b.filter((x) => x.marcado).map((x) => x.id);
  let v3 = await veWid({}); assert.deepEqual([marcadoWid(v3), v3.b.map((x) => x.nombre), v3.supa], [['periodo:d30'], ['Ver hoy', 'Ver 7 días', 'Ver 30 días', 'Ver todo'], 1], 'empieza en 30 dias');
  assert.ok(['+2.526', '+50,52 L', '78 ventas con un margen del 24,6%.', 'Un 18,2% más que los 30 días anteriores.', '1 caduca hoy', '1.235', '35 por revisar', '400 en mano', '800 publicado', '+36', '2 de 2 conectados'].every((x) => v3.t.includes(x)), v3.t.join(' | '));
  for (const [toque, si, kekos] of [['hoy', ['+765', '2 ventas con un margen del 24,6%.', 'Ayer: −320 c.', 'jue', 'Hoy'], ['+12', '+3']], ['d7', ['+1.100', 'Un 5,5% menos que los 7 días anteriores.', '7 días'], ['+24', '+6']], ['todo', ['+91.234', '+1.824,68 L', '1.200 ventas con un margen del 24,6%.', 'Desde el principio.', 'Todo'], ['+1.200', '+300']]]) {
    v3 = await veWid({ toque: 'periodo:' + toque }); assert.deepEqual([marcadoWid(v3), v3.supa], [['periodo:' + toque], 0], toque + ': cambia sin volver a pedir los datos'); assert.ok([...si, ...kekos].every((x) => v3.t.includes(x)), toque + ': ' + v3.t.join(' | '));
  }
  assert.deepEqual(marcadoWid(await veWid({ ahora: '2026-12-25T00:45:00Z' })), ['periodo:todo'], 'el siguiente refresco conserva el elegido'); assert.deepEqual(marcadoWid(await veWid({ toque: 'periodo:otro' })), ['periodo:todo'], 'un boton que no existe no cambia nada');
  assert.equal((await veWid({ toque: 'periodo:hoy', ahora: '2026-12-25T01:30:00Z' })).supa, 1, 'con datos de hace rato, tocar un boton los vuelve a pedir');
  // La app dice «ROI» desde enero de 2027; el script del widget (va tal cual, lo hace el Claude de la Mac) sigue diciendo
  // «con un margen del» hasta su proxima version. Al cambiarlo, estas comparaciones avisan.
  assert.ok(textoWid.includes('con un margen del') && !textoWid.includes('con un ROI del'), 'el widget ya dice ROI: quitar esta excepcion y poner «ROI» en las dos pruebas de arriba');
  // Las demas frases son las del Resumen de la app, en cada caso y periodo.
  const tabWid = await import(pathToFileURL(path.join(RAIZ_WID, 'public', 'js', 'core', 'tablero.js')).href);
  for (const [id, per] of [['d7', '7'], ['d30', '30']]) for (const v of [{ tipo: 'sube', valor: 0.442 }, { tipo: 'sube', valor: 12.3456 }, { tipo: 'baja', valor: -0.12 }, { tipo: 'baja', valor: null }, { tipo: 'igual', valor: 0.0001 }, { tipo: 'nuevo', valor: null }]) {
    const json = { ...resumenWid, realizado: { ...resumenWid.realizado, [id]: cifraWid(500, 4, v) } }; v3 = await veWid({ archivos: new Map(), toque: 'periodo:' + id, supa: { estado: 200, json } });
    assert.ok(v3.t.includes(tabWid.fraseVariacion(v, tabWid.textoPeriodo(per, new Date()).comparado)), `${id} ${v.tipo} ${v.valor}: ` + v3.t.slice(5, 14).join(' | '));
  }
  const vistaResWid = leerFuente('js', 'vistas', 'Resumen.js'); for (const [frase, veces] of [['Sin ventas en este período.', 2], ['Cuando el Sniper o tú vendan algo, aquí verás crecer tu ganancia.', 1]]) assert.equal(vistaResWid.split(frase).length - 1, veces, 'el Resumen dice: ' + frase);
  const vacioWid = { ...resumenWid, realizado: Object.fromEntries(['hoy', 'ayer', 'd7', 'd30', 'todo'].map((k) => [k, cifraWid(0, 0)])), historia: [], kekos: [], capital: { total: 0, revisar: { costo: 0 }, mano: { costo: 0 }, publicado: { costo: 0 } }, por_dia: resumenWid.por_dia.map((x) => ({ ...x, ganancia: 0 })), caducan_hoy: { ofertas: 0 } };
  for (const [toque, frases] of [['d30', ['Sin ventas en este período.', 'Todo en orden', 'Aún no hay kekos con furnis']], ['todo', ['Cuando el Sniper o tú vendan algo,', 'aquí verás crecer tu ganancia.']]]) { v3 = await veWid({ archivos: new Map(), toque: 'periodo:' + toque, supa: { estado: 200, json: vacioWid } }); assert.ok(frases.every((x) => v3.t.includes(x)), v3.t.join(' | ')); }
  // Sin la segunda migracion: ni «Todo» ni 7 dias por keko (muestran lo de hoy y lo dicen). Sin botones en Scriptable, el titulo dice el periodo.
  const viejo26 = JSON.parse(JSON.stringify(resumenWid)); delete viejo26.realizado.todo; delete viejo26.historia; for (const k of viejo26.kekos) { delete k.d7; delete k.todo; }
  v3 = await veWid({ archivos: memWid, supa: { estado: 200, json: viejo26 }, ahora: '2026-12-25T03:30:00Z', toque: 'periodo:todo' }); assert.deepEqual([v3.b.map((x) => x.id), marcadoWid(v3)], [['periodo:hoy', 'periodo:d7', 'periodo:d30'], ['periodo:d30']], 'sin «Todo» vuelve a 30 dias');
  v3 = await veWid({ archivos: new Map(), supa: { estado: 200, json: viejo26 }, toque: 'periodo:d7' }); assert.ok(v3.t.includes('+1.100') && v3.t.filter((x) => x === 'Hoy').length === 3 && v3.t.includes('+12'), v3.t.join(' | '));
  v3 = await veWid({ archivos: new Map(), sinBotones: true }); assert.deepEqual([v3.b, v3.t.includes('Ganancia, 30 días')], [[], true]);
  // En todos los iPhone y en los dos tamaños: siempre en Grafito, con «c» y sin «cr».
  for (const pantalla of [320, 360, 375, 390, 393, 402, 414, 428, 430, 440]) for (const tamaño of ['large', 'medium']) { v3 = await veWid({ archivos: new Map(), pantalla, tamaño, claro: true }); assert.deepEqual([v3.m.widget.backgroundColor.hex, v3.m.widget.backgroundColor.dos], ['#282828', undefined], 'siempre oscuro'); assert.ok(v3.t.includes('c') && !v3.t.some((x) => /\bcr\b/.test(x)) && v3.t.includes('Sol_Demo') === (tamaño === 'large')); }
  for (const b2 of ['**Hoy**', '**7 días** y **30 días**', '**Todo**']) assert.ok(guiaWid.includes('\n| ' + b2 + ' | '), 'la guia explica el boton ' + b2); assert.ok(/Siempre es oscuro/.test(guiaWid) && !/\*\*cr\*\*|Todo al día/.test(guiaWid));
  ok('script del widget, botones: Hoy, 7 dias, 30 dias y Todo cambian la cifra, la frase y los kekos sin volver a pedir los datos y el elegido se recuerda; las frases son las del Resumen; sin la segunda migracion o sin botones en Scriptable sigue funcionando; siempre oscuro en diez tamaños de iPhone');
  ok('script del widget: tal cual se probo en el iPhone; del codigo que dibuja la app salen los tres datos y se conecta; el token va solo a su Supabase y al llavero; un codigo malo no cambia nada; cada mensaje de error esta en la guia');

  // ── La guia (docs/WIDGET-IPHONE.md) y el README ──
  const leemeWid = fs.readFileSync(path.join(RAIZ_WID, 'README.md'), 'utf8');
  const anclas = (t) => new Set([...t.replace(/```[\s\S]*?```/g, '').matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-')));
  for (const [nombre, texto, dir] of [['docs/WIDGET-IPHONE.md', guiaWid, 'docs'], ['README.md', leemeWid, '.']]) {
    const enlaces = [...texto.matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)].map((m) => m[1] || m[2]);
    for (const e of enlaces.filter((x) => !/^https?:/.test(x))) { const [archivo, ancla] = e.split('#'); const destino = path.join(RAIZ_WID, dir, archivo || path.basename(nombre)); assert.ok(fs.existsSync(destino), `${nombre}: no existe ${e}`); if (ancla) assert.ok(anclas(fs.readFileSync(destino, 'utf8')).has(decodeURIComponent(ancla)), `${nombre}: no hay una seccion #${ancla}`); }
    for (const e of enlaces.filter((x) => /xJp-P\/Habbo-inventario\/(blob\/)?main\//.test(x))) assert.ok(fs.existsSync(path.join(RAIZ_WID, e.split(/\/main\//)[1].split('#')[0])), `${nombre}: no existe ${e}`);
  }
  const imagenesWid = fs.readdirSync(path.join(RAIZ_WID, 'docs', 'img', 'widget')); for (const f of imagenesWid) assert.ok(guiaWid.includes('img/widget/' + f), f + ' no se usa');
  assert.ok([...guiaWid.matchAll(/<img [^>]+>/g)].every((m) => /alt="[^"]{8,}"/.test(m[0])), 'cada imagen dice que muestra');
  assert.ok(anclas(guiaWid).has(wid.GUIA_SCRIPT.split('#')[1]) && anclas(guiaWid).has(wid.GUIA_ACTUALIZAR.split('#')[1]) && wid.GUIA.endsWith('/blob/main/docs/WIDGET-IPHONE.md'), 'el codigo del paso 2 abre la seccion del script');
  assert.ok(fs.existsSync(path.join(RAIZ_WID, 'public', 'img', 'widget-ejemplo.webp')) && modalWid.includes("'/img/widget-ejemplo.webp'"));
  for (const [n, t] of [['la guia', guiaWid], ['el README', leemeWid]]) assert.match(t, /exactamente `HabboInventario`/, n + ' avisa del nombre exacto'); assert.match(modalWid, /exactamente ', nombreScript\(\)/, 'y el asistente'); assert.equal(wid.NOMBRE_SCRIPT + '.js', path.basename(rutaWid));
  ok(`guia del widget: sus enlaces, secciones e imagenes (${imagenesWid.length + 1}) existen, cada imagen se describe, y la guia, el README y el asistente avisan del nombre exacto`);

  // ── Notificaciones del sistema (electron/notificaciones.js, con piezas falsas) ──
  const notif = require('../electron/notificaciones');
  assert.equal(notif.APP_ID, paquete.build.appId, 'el AUMID de Windows es el appId que el instalador pone en el acceso directo');
  const dirPref = fs.mkdtempSync(path.join(os.tmpdir(), 'habbo-pref-'));
  const pref = notif.crearPreferencias(dirPref);
  assert.deepEqual(pref.leer(), { inventario: true, catalogo: true, ventas: true }, 'encendidas si nunca se tocaron');
  assert.deepEqual(pref.guardar({ catalogo: false, inventario: 'si', raro: true }), { inventario: true, catalogo: false, ventas: true });
  assert.deepEqual(notif.crearPreferencias(dirPref).leer(), { inventario: true, catalogo: false, ventas: true }, 'quedan guardadas en la carpeta de datos');
  class NotificacionFalsa {
    constructor(o) { this.o = o; this.manejadores = {}; NotificacionFalsa.creadas.push(this); }
    static isSupported() { return true; }
    on(evento, cb) { this.manejadores[evento] = cb; return this; }
    show() { this.mostrada = true; }
  }
  NotificacionFalsa.creadas = [];
  const ventanaFalsa = {
    llamadas: [], min: false, foco: true,
    isDestroyed() { return false; }, isVisible() { return true; }, isMinimized() { return this.min; }, isFocused() { return this.foco; },
    restore() { this.llamadas.push('restore'); this.min = false; }, show() { this.llamadas.push('show'); }, focus() { this.llamadas.push('focus'); },
  };
  const abiertos = [];
  const avisador = notif.crearNotificaciones({ Notification: NotificacionFalsa, ventana: () => ventanaFalsa, preferencias: pref, alAbrir: (d) => abiertos.push(d) });
  const evAud = { tipo: 'auditoria', avisos: [{ keko: 'Un keko con un nombre muy largo', titulo: 'Auditoría de Un keko', cuerpo: 'Hay algo nuevo', silencioso: true }] };
  avisador.alEvento(evAud);
  assert.equal(NotificacionFalsa.creadas.length, 0, 'si estas mirando la app no sale la notificacion');
  ventanaFalsa.foco = false; ventanaFalsa.min = true;
  avisador.alEvento(evAud);
  const toast = NotificacionFalsa.creadas[0];
  assert.deepEqual([NotificacionFalsa.creadas.length, toast.o.title, toast.o.silent, toast.mostrada, avisador.vivas()], [1, 'Auditoría de Un keko', true, true, 1]);
  assert.ok(toast.o.id.length <= 16 && toast.o.id === notif.idAuditoria('Un keko con un nombre muy largo'), 'un id corto y fijo por keko (el aviso nuevo reemplaza al anterior)');
  toast.manejadores.click();
  assert.deepEqual([ventanaFalsa.llamadas, abiertos, avisador.vivas()], [['restore', 'show', 'focus'], [{ vista: 'auditoria', keko: 'Un keko con un nombre muy largo' }], 0],
    'el clic restaura la ventana, la trae al frente y abre la Auditoria de ese keko');
  ventanaFalsa.min = true;
  avisador.alEvento({ tipo: 'catalogo-nuevo', titulo: 'Catálogo', cuerpo: 'Nuevo' });
  assert.equal(NotificacionFalsa.creadas.length, 1, 'el aviso del catalogo esta apagado en las preferencias');
  const evVen = { tipo: 'ventas', avisos: [{ keko: 'Sol_Demo', titulo: 'Vendido en Sol_Demo', cuerpo: '1 × Corona Estrella a 128 c · +10 c de ganancia', silencioso: false,
    destino: { vista: 'inventario', filtro: 'vendido', keko: 'Sol_Demo' } }] };
  avisador.alEvento(evVen);
  const toastV = NotificacionFalsa.creadas[NotificacionFalsa.creadas.length - 1];
  assert.deepEqual([NotificacionFalsa.creadas.length, toastV.o.title, toastV.o.id, toastV.o.id.length <= 16], [2, 'Vendido en Sol_Demo', notif.idVentas('Sol_Demo'), true]);
  toastV.manejadores.click();
  assert.deepEqual(abiertos[abiertos.length - 1], { vista: 'inventario', filtro: 'vendido', keko: 'Sol_Demo' }, 'el clic en el aviso de ventas abre Vendido de ese keko');
  pref.guardar({ ventas: false });
  ventanaFalsa.min = true;
  avisador.alEvento(evVen);
  assert.equal(NotificacionFalsa.creadas.length, 2, 'con las ventas apagadas en Ajustes, no sale');
  pref.guardar({ ventas: true });
  // Lo que volvio del Mercadillo: va con el interruptor del inventario y el clic abre Comprado.
  const evReg = { tipo: 'regresos', avisos: [{ keko: 'Sol_Demo', titulo: 'Volvió del Mercadillo en Sol_Demo', cuerpo: '1 × Trono HC: su oferta caducó sin venderse.', silencioso: false,
    destino: { vista: 'inventario', filtro: 'comprado', keko: 'Sol_Demo' } }] };
  ventanaFalsa.min = true;
  avisador.alEvento(evReg);
  const toastR = NotificacionFalsa.creadas[NotificacionFalsa.creadas.length - 1];
  assert.deepEqual([NotificacionFalsa.creadas.length, toastR.o.title, toastR.o.id, toastR.o.id.length <= 16, toastR.o.id !== notif.idVentas('Sol_Demo')],
    [3, 'Volvió del Mercadillo en Sol_Demo', notif.idRegresos('Sol_Demo'), true, true], 'su propio id corto por keko (no reemplaza al de las ventas)');
  toastR.manejadores.click();
  assert.deepEqual(abiertos[abiertos.length - 1], { vista: 'inventario', filtro: 'comprado', keko: 'Sol_Demo' }, 'el clic abre Comprado de ese keko');
  pref.guardar({ inventario: false });
  ventanaFalsa.min = true;
  avisador.alEvento(evReg);
  assert.equal(NotificacionFalsa.creadas.length, 3, 'con el inventario apagado en Ajustes, tampoco sale');
  pref.guardar({ inventario: true });
  ventanaFalsa.min = false; ventanaFalsa.foco = true;
  assert.equal(avisador.probar(), 'mostrada', 'la de prueba sale aunque estes mirando la app');
  ok('notificaciones: AUMID = appId, solo si no estas mirando la app, respetan tus preferencias y el clic abre la Auditoria del keko, Vendido (ventas del Sniper) o Comprado (lo que volvio del Mercadillo)');

  // ── Mac (plan B): el Dock rebota y muestra un globo con los avisos sin ver ──
  const dockFalso = { rebotes: 0, globos: [], rebotar() { this.rebotes++; }, globo(n) { this.globos.push(n); } };
  const ventanaMac = { ...ventanaFalsa, llamadas: [], min: false, foco: false };
  pref.guardar({ catalogo: true });
  const avisadorMac = notif.crearNotificaciones({ Notification: NotificacionFalsa, dock: dockFalso, ventana: () => ventanaMac, preferencias: pref });
  const creadasAntes = NotificacionFalsa.creadas.length;
  const avisoKeko = (keko, silencioso) => ({ tipo: 'auditoria', avisos: [{ keko, titulo: 'Auditoría de ' + keko, cuerpo: '…', silencioso }] });
  avisadorMac.alEvento(avisoKeko('KekoA', false));
  avisadorMac.alEvento(avisoKeko('KekoA', true));
  avisadorMac.alEvento(avisoKeko('KekoB', false));
  avisadorMac.alEvento({ tipo: 'catalogo-nuevo', titulo: 'Catálogo', cuerpo: 'Nuevo' });
  assert.deepEqual([dockFalso.rebotes, dockFalso.globos, NotificacionFalsa.creadas.length], [3, [1, 1, 2, 3], creadasAntes],
    'sin notificacion del sistema: rebota (el aviso repetido del mismo keko, sin rebote) y el globo cuenta los avisos sin ver');
  avisadorMac.alActivar();
  assert.deepEqual([ventanaMac.llamadas, dockFalso.globos[dockFalso.globos.length - 1], avisadorMac.sinVer()], [['show', 'focus'], 0, 0],
    'clic en el Dock: la ventana vuelve al frente y el globo desaparece');
  avisadorMac.alEvento(avisoKeko('KekoA', false));
  avisadorMac.alVolver();
  assert.equal(dockFalso.globos[dockFalso.globos.length - 1], 0, 'volver a la app (la ventana toma el foco) tambien lo borra');
  ventanaMac.foco = true;
  const globosAntes = dockFalso.globos.length;
  avisadorMac.alEvento(avisoKeko('KekoC', false));
  assert.equal(dockFalso.globos.length, globosAntes, 'si estas mirando la app, el Dock no hace nada');
  ok('notificaciones en Mac (plan B): el Dock rebota y su globo cuenta los avisos sin ver; al volver a la app o hacer clic en el Dock, el globo desaparece');

  // ── «Exportar CSV» del Historial en la app de escritorio (electron/archivos.js, con piezas falsas) ──
  const archivosEl = require('../electron/archivos');
  assert.deepEqual(['historial-ventas-2026-10-03.csv', '..\\..\\Windows\\sys32.csv', 'a/b/c.CSV', 'con<raro>:nombre?', '', '...csv'].map(archivosEl.nombreSeguro),
    ['historial-ventas-2026-10-03.csv', 'sys32.csv', 'c.csv', 'conraronombre.csv', 'historial-ventas.csv', 'historial-ventas.csv'], 'solo el nombre, sin carpetas ni caracteres que Windows no admite, y con .csv');
  const dirCsv = fs.mkdtempSync(path.join(os.tmpdir(), 'hbi-csv-'));
  const pedidos = [];
  const mostrados = [];
  let respuestaDialogo = { canceled: false, filePath: path.join(dirCsv, 'mis ventas') };
  const arch = archivosEl.crearArchivos({
    dialogo: { showSaveDialog: async (ventana, op) => { pedidos.push({ ventana, op }); return respuestaDialogo; } },
    carpetaDescargas: () => 'C:\\Usuarios\\x\\Descargas', mostrar: (r) => mostrados.push(r),
  });
  const contenidoCsv = '\uFEFFFecha;Furni\r\n2026-10-03;Dragón Hanami\r\n';
  const guardado = await arch.guardarCsv('VENTANA', { nombre: 'historial-ventas-2026-10-03.csv', contenido: contenidoCsv });
  assert.deepEqual([pedidos[0].ventana, pedidos[0].op.defaultPath, pedidos[0].op.filters[0].extensions], ['VENTANA', path.join('C:\\Usuarios\\x\\Descargas', 'historial-ventas-2026-10-03.csv'), ['csv']],
    'el «Guardar como» propone Descargas y el nombre del archivo');
  assert.deepEqual([guardado.nombre, guardado.ruta], ['mis ventas.csv', path.join(dirCsv, 'mis ventas.csv')], 'sin extension, se le pone .csv');
  const bytesCsv = fs.readFileSync(guardado.ruta);
  assert.deepEqual([...bytesCsv.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'con BOM: Excel lee bien los acentos');
  assert.equal(bytesCsv.toString('utf8'), contenidoCsv);
  respuestaDialogo = { canceled: true, filePath: '' };
  assert.equal(await arch.guardarCsv(null, { nombre: 'x.csv', contenido: 'a' }), null, 'cancelar el dialogo no guarda nada');
  await rechaza(arch.guardarCsv(null, { nombre: 'x.csv', contenido: 'x'.repeat(archivosEl.TOPE_BYTES + 1) }), /demasiado grande/);
  assert.deepEqual([arch.mostrarArchivo(guardado.ruta), arch.mostrarArchivo('C:\\Windows\\notepad.exe'), arch.mostrarArchivo(42), mostrados], [true, false, false, [guardado.ruta]],
    '«Mostrar» solo abre lo que se guardo en esta sesion');
  fs.rmSync(dirCsv, { recursive: true, force: true });
  const preloadTxt = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  const mainTxt = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.ok(/guardarCsv:.*'app:guardar-csv'/.test(preloadTxt) && /mostrarArchivo:.*'app:mostrar-archivo'/.test(preloadTxt), 'el puente de la interfaz expone guardarCsv y mostrarArchivo');
  assert.ok(mainTxt.includes("ipcMain.handle('app:guardar-csv'") && mainTxt.includes("ipcMain.handle('app:mostrar-archivo'"), 'y el proceso principal los atiende');
  ok('exportar CSV en la app de escritorio: «Guardar como» en Descargas con el nombre del archivo, con BOM y .csv; cancelar no guarda; nombres sin carpetas; «Mostrar» solo lo guardado');

  // ── Lo que se publica: el README al dia con las migraciones y ninguna maqueta en la app ──
  // Las opcionales (la app no las necesita) no van en la tabla: nadie tiene que correrlas.
  const migs = fs.readdirSync(path.join(__dirname, '..', 'supabase', 'migrations')).filter((f) => f.endsWith('.sql') && !OPCIONALES.some((o) => o.archivo === f)).sort();
  const readmeTxt = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  const enTabla = [...readmeTxt.matchAll(/^\| (\d+) \| `(\d{14}_\w+\.sql)` \|/gm)];
  assert.deepEqual(enTabla.map((m) => m[2]), migs, 'la tabla del README lista todas las migraciones, en orden');
  assert.deepEqual(enTabla.map((m) => Number(m[1])), migs.map((_, i) => i + 1));
  assert.ok(readmeTxt.includes(`(${migs.length} archivos \`.sql\`, en orden)`), 'y la tabla de pasos dice cuantas son');
  const iPub = paquete.build.files.indexOf('public/**/*');
  assert.ok(iPub >= 0 && paquete.build.files.indexOf('!public/maqueta-*') > iPub, 'las maquetas no van en el instalador (la exclusion, despues de public)');
  const candado = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package-lock.json'), 'utf8'));
  assert.deepEqual([candado.version, candado.packages[''].version], [paquete.version, paquete.version], 'package-lock.json con la misma version');
  ok(`publicar: el README lista las ${migs.length} migraciones en orden, package-lock lleva la misma version y las maquetas no van en el instalador`);

  // ── Nada personal del dueño en lo que se publica (v2.3.1) ──
  // Los nombres reales de sus kekos estuvieron en ejemplos y pruebas hasta la 2.3.0. La lista de lo
  // que no puede volver es privada: .claude/nombres-privados.txt, que git ignora (escribirla aqui
  // la publicaria). Si aparece algo, se dice donde y que linea de la lista es, no el nombre.
  // Con «+» delante, lo que si puede salir (la cuenta de GitHub: de ella dependen las actualizaciones).
  const leerPrivados = (texto) => {
    const lineas = texto.split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith('#'));
    return { nombres: lineas.filter((l) => !l.startsWith('+')), permitidos: lineas.filter((l) => l.startsWith('+')).map((l) => l.slice(1).trim()) };
  };
  const buscarPrivados = (texto, { nombres, permitidos }) => {
    const esLetra = (c) => /[a-z0-9]/.test(c || '');
    // Un nombre corto, solo entero: tres letras seguidas salen por casualidad en cualquier codigo.
    const lugares = (t, n, entero) => {
      const r = [];
      for (let en = t.indexOf(n); en >= 0; en = t.indexOf(n, en + 1)) if (!entero || (!esLetra(t[en - 1]) && !esLetra(t[en + n.length]))) r.push(en);
      return r;
    };
    let limpio = texto.replace(/sha\d+-[A-Za-z0-9+/=]+/g, '').toLowerCase();
    for (const p of permitidos) for (const en of lugares(limpio, p, true)) limpio = limpio.slice(0, en) + ' '.repeat(p.length) + limpio.slice(en + p.length);
    return nombres.map((n, k) => k).filter((k) => lugares(limpio, nombres[k], nombres[k].length < 5).length > 0);
  };
  const listaPrueba = leerPrivados('# comentario\n Keko_Real \r\n\nqwz\n+ qwz-p\n+qwzp\n');
  assert.deepEqual(listaPrueba, { nombres: ['keko_real', 'qwz'], permitidos: ['qwz-p', 'qwzp'] });
  for (const [texto, esperado] of [["keko: 'keko_real'", [0]], ['migeKeko_Real8', [0]], ['en QWZ.', [1]], ['Keko_Real y qWz', [0, 1]], ['', []], ['github.com/qWz-P/app', []],
    ['io.github.qwzp.app', []], ['"sha512-aa/qwz/bb=="', []], ['aqwzb', []], ['qWz-Po', [1]], ['qWz-P y qWz', [1]]]) {
    assert.deepEqual(buscarPrivados(texto, listaPrueba), esperado, 'buscarPrivados: ' + texto);
  }
  const raizRepo = path.join(__dirname, '..');
  const rutaPrivados = path.join(raizRepo, '.claude', 'nombres-privados.txt');
  let revisados = 'sin la lista privada solo se prueba la busqueda';
  if (fs.existsSync(rutaPrivados)) {
    const privados = leerPrivados(fs.readFileSync(rutaPrivados, 'utf8'));
    assert.ok(privados.nombres.length > 0, 'la lista privada no puede estar vacia');
    const git = (...args) => require('child_process').execFileSync('git', args, { cwd: raizRepo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    // Lo que ya sigue git y lo nuevo que no ignora (lo que entraria en el proximo commit).
    const archivos = git('ls-files', '-z', '-c', '-o', '--exclude-standard').split('\0').filter((f) => f && fs.existsSync(path.join(raizRepo, f)));
    assert.ok(archivos.length > 50 && archivos.includes('scripts/verificar.js'), 'se revisan los archivos del repositorio');
    assert.ok(!archivos.some((f) => f.startsWith('.claude/')), 'la lista privada no se sube');
    const hallados = [];
    for (const f of archivos) {
      const bytes = fs.readFileSync(path.join(raizRepo, f));
      if (buscarPrivados(f, privados).length) hallados.push(f + ' (en el nombre del archivo)');
      if (bytes.includes(0)) continue;   // imagenes
      const texto = bytes.toString('utf8');
      if (!buscarPrivados(texto, privados).length) continue;
      texto.split('\n').forEach((l, k) => { for (const n of buscarPrivados(l, privados)) hallados.push(`${f}:${k + 1} (nombre ${n + 1} de la lista)`); });
    }
    // Y los mensajes de los commits que todavia no se suben.
    let mensajes = '';
    try { mensajes = git('log', 'origin/main..HEAD', '--format=%h %B'); } catch (_) { /* sin remoto */ }
    if (buscarPrivados(mensajes, privados).length) hallados.push('un mensaje de commit sin subir');
    assert.deepEqual(hallados, [], 'hay datos personales en lo publico');
    revisados = archivos.length + ' archivos y los commits sin subir, limpios';
  }
  ok(`publicar: ningun nombre real de los kekos ni dato personal en lo publico (${revisados})`);

  // ── «Novedades»: el historial, cuando se abre sola y la version de la cabecera (v2.4.0) ──
  const { CHANGELOGS } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'datos', 'changelogs.js')).href);
  const nov = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'novedades.js')).href);
  const deChangelog = [...fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8').matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]);
  assert.equal(deChangelog[0], paquete.version, 'el CHANGELOG empieza por la version que se va a publicar');
  assert.deepEqual(Object.keys(CHANGELOGS), deChangelog, 'public/js/datos/changelogs.js y CHANGELOG.md cuentan las mismas versiones, de la mas nueva a la primera');
  for (const [version, secciones] of Object.entries(CHANGELOGS)) {
    assert.ok(Array.isArray(secciones) && secciones.length, `novedades ${version}: secciones`);
    assert.equal(new Set(secciones.map((x) => x[0])).size, secciones.length, `novedades ${version}: subtitulos sin repetir`);
    for (const x of secciones) {
      assert.ok(Array.isArray(x) && x.length >= 2 && x.every((t) => typeof t === 'string' && t.trim() === t && t), `novedades ${version}: [subtitulo, parrafos...]`);
      assert.ok(x[0].length <= 32 && !/[.:]$/.test(x[0]), `novedades ${version}: subtitulo corto («${x[0]}»)`);
      for (const t of x.slice(1)) assert.ok(t.length <= 300 && /[.»)]$/.test(t), `novedades ${version}: parrafos cortos (${t.length}: «${t.slice(0, 50)}»)`);
      for (const t of x) {
        assert.doesNotMatch(t, /\b(SQL|JSON|endpoint|RPC|Supabase|API|payload|backend|frontend|FIFO)\b|migraci|servidor|base de datos/i, `novedades ${version}: sin tecnicismos`);
        assert.doesNotMatch(t, /[¡!]|\p{Extended_Pictographic}/u, `novedades ${version}: sobrias, sin exclamaciones ni emojis`);
      }
    }
  }
  const histN = nov.historialDeNovedades(paquete.version);
  assert.deepEqual(histN.map((v) => v.version), deChangelog, 'la version que corre arriba y todas las anteriores debajo');
  assert.deepEqual(histN.map((v) => v.secciones.map((x) => [x.titulo, ...x.parrafos])), Object.values(CHANGELOGS), 'con todo su texto');
  const deMentira = { '1.9.0': [['A', 'a.']], '1.10.1': [['B', 'b.', 'c.']], '2.0.0': [['C', 'd.']], '1.10.0': [['D', 'e.']] };
  assert.deepEqual(nov.historialDeNovedades('1.10.1', deMentira).map((v) => v.version), ['1.10.1', '1.10.0', '1.9.0'], 'por numero (la 1.10 va despues de la 1.9) y nada mas nuevo que la que corre');
  assert.deepEqual(nov.historialDeNovedades('1.10.1', deMentira)[0], { version: '1.10.1', secciones: [{ titulo: 'B', parrafos: ['b.', 'c.'] }] });
  assert.deepEqual([nov.historialDeNovedades('1.9.9', deMentira).map((v) => v.version), nov.historialDeNovedades('1.0.0', deMentira)], [['1.9.0'], []], 'una version sin entrada muestra las anteriores');
  const tocaN = (o) => nov.novedadesAMostrar({ changelogs: deMentira, ...o });
  assert.deepEqual([tocaN({ version: '2.0.0', vista: '1.10.1' }), tocaN({ version: '2.0.0', vista: null }), tocaN({ version: '2.0.0', vista: '2.0.0' }), tocaN({ version: '9.9.9', vista: '2.0.0' }), tocaN({ version: undefined, vista: null })],
    ['2.0.0', '2.0.0', null, null, null], 'sola: una vez por version, tambien en el primer arranque; sin entrada, nada');
  assert.deepEqual([nov.previsualizacionPedida('?novedades'), nov.previsualizacionPedida('?a=1&novedades=1.3.0'), nov.previsualizacionPedida('?novedadesx'), nov.previsualizacionPedida('')], [true, '1.3.0', null, null]);
  assert.deepEqual([tocaN({ version: '2.0.0', vista: '2.0.0', forzar: true }), tocaN({ version: '9.9.9', vista: '9.9.9', forzar: true }), tocaN({ version: '2.0.0', vista: '2.0.0', forzar: '1.9.0' }), tocaN({ version: '2.0.0', forzar: '7.7.7' })],
    ['2.0.0', '2.0.0', '1.9.0', null], '?novedades: la que corre, la mas reciente si no tiene entrada, o la que se pida');
  // La misma ventana en los dos casos, y la version en la cabecera (fuera de las vistas: sale en todas).
  const appNov = leerFuente('js', 'app.js'), modalNov = leerFuente('js', 'componentes', 'NovedadesModal.js'), cssNov = leerFuente('css', 'styles.css');
  assert.equal(appNov.split('h(NovedadesModal').length - 1, 1, 'una sola ventana de novedades');
  assert.match(appNov, /var mostrar = novedadesAMostrar\([^\n]+\n\s+if \(mostrar\) setNovedades\(mostrar\);/, 'se abre sola');
  assert.match(appNov, /className: 'cab-version', onClick: function \(\) \{ setNovedades\(cuenta\.version\); \}[^]{0,220}'v' \+ cuenta\.version\) : null,\n\s+h\('button', \{ className: 'redondo'/, 'y desde la version, en la cabecera, junto al tema');
  // Solo la cierra su boton: ni Esc ni un clic en el fondo. Se dibuja con un React minimo y se pulsa todo.
  const codigoNov = modalNov.replace(/^\s*\/\/.*$/gm, '');
  assert.deepEqual([...codigoNov.matchAll(/onClose/g)].length, 1, 'onClose, en un solo sitio'); assert.match(codigoNov, /ref: cerrarBoton, onClick: props\.onClose, 'aria-label': 'Cerrar'/, 'el del boton');
  {
    const oyentes = [], efectos = [], docAntes = global.document, winAntes = global.window; let cierres = 0;
    const nodo = () => ({ focus() { global.document.activeElement = this; } }), cuerpoDoc = nodo();
    global.document = { body: cuerpoDoc, activeElement: cuerpoDoc, contains: () => true, addEventListener: (t, f) => oyentes.push([t, f]), removeEventListener: (t, f) => { const i = oyentes.findIndex((x) => x[0] === t && x[1] === f); if (i >= 0) oyentes.splice(i, 1); } };
    const h = (tipo, props, ...hijos) => ({ tipo, props: props || {}, hijos: hijos.flat(9).filter(Boolean) }), refs = [];
    const useRef = () => { const r = { current: nodo() }; refs.push(r); return r; }, useEffect = (f) => efectos.push(f);
    const fabrica = new Function('h', 'useEffect', 'useRef', 'historialDeNovedades', 'Ico', modalNov.replace(/^import .*$/gm, '').replace('export function', 'return function'));
    try {
      const arbol = fabrica(h, useEffect, useRef, nov.historialDeNovedades, 'ico')({ desde: paquete.version, onClose: () => { cierres++; } }); const quitar = efectos.map((f) => f());
      const todos = (n) => [n, ...n.hijos.filter((x) => x && x.hijos).flatMap(todos)], piezas = todos(arbol), conClic = piezas.filter((n) => Object.keys(n.props).some((k) => /^on[A-Z]/.test(k)));
      assert.equal(piezas.filter((n) => n.tipo === 'h3').length, histN.length, 'dibuja todas las versiones'); assert.match(arbol.props.className, /modal-overlay/);
      assert.deepEqual(conClic.map((n) => [n.tipo, n.props['aria-label'], Object.keys(n.props).filter((k) => /^on/.test(k))]), [['button', 'Cerrar', ['onClick']]], 'lo unico que se puede pulsar es el boton de cerrar: el fondo no');
      for (const key of ['Escape', 'Esc', 'Enter', ' ', 'Tab', 'Tab']) for (const [t, f] of oyentes) if (/^key/.test(t)) f({ key, stopPropagation() {}, preventDefault() {} });
      assert.ok(oyentes.length && oyentes.every(([t]) => t === 'keydown'), 'fuera de la ventana solo escucha el teclado'); assert.equal(cierres, 0, 'ni Esc ni ninguna tecla la cierran');
      conClic[0].props.onClick(); assert.equal(cierres, 1, 'su boton, si'); quitar.forEach((f) => f && f()); assert.equal(oyentes.length, 0, 'al cerrar no queda nada escuchando');
    } finally { global.document = docAntes; global.window = winAntes; if (docAntes === undefined) delete global.document; if (winAntes === undefined) delete global.window; }
  }
  assert.deepEqual([...modalNov.matchAll(/h\(Ico, \{ name: '(\w+)'/g)].map((m) => m[1]), ['x'], 'sin mas iconos que el de cerrar');
  // En la ventana mas angosta solo se encoge el nombre del keko que filtra; lo demas, entero.
  assert.ok(cssNov.includes('#cab-acciones,.cab-titulo,.cab-tasa{flex:none}') && /\.btn-errores\{[^}]*flex:none;white-space:nowrap/.test(cssNov) && /\.cab-version\{flex:none;/.test(cssNov) && cssNov.includes('.main-header:has(.cab-filtro) .btn-errores span{display:none}'));
  ok(`novedades: ${histN.length} versiones, las mismas del CHANGELOG, en secciones cortas, sobrias y sin tecnicismos; la que corre arriba; salen solas una vez tras actualizar y desde la version de la cabecera, siempre en la misma ventana, que solo se cierra con su boton`);

  // ── Errores visibles (v1.6.1): registro, informe para copiar y espera maxima ──
  const errMod = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'errores.js')).href);
  const apiMod = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'api.js')).href);
  errMod.limpiarErrores();
  const lento = http.createServer((req, res) => {
    if (req.url === '/roto') { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Supabase: canceling statement due to statement timeout (57014)', detalle: 'at listarCompras (backend/services/negocio.js:49:12)' })); return; }
    if (req.url === '/sesion') { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Inicia sesion', codigo: 'SIN_SESION' })); return; }
    // /colgado: nunca responde.
  });
  await new Promise((r) => lento.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + lento.address().port;
  const colgado = await apiMod.API.intentar('GET', base + '/colgado', null, { espera: 150 });
  assert.deepEqual([colgado.datos, colgado.error.codigo, colgado.error.metodo, /150|0 s/.test(colgado.error.message)], [null, 'SIN_RESPUESTA', 'GET', true], 'una peticion colgada es un error visible, no un spinner eterno');
  const roto = await apiMod.API.intentar('GET', base + '/roto');
  assert.deepEqual([roto.error.status, roto.error.detalle, roto.error.ruta], [500, 'at listarCompras (backend/services/negocio.js:49:12)', base + '/roto']);
  await apiMod.API.intentar('GET', base + '/sesion');
  lento.closeAllConnections();
  lento.close();
  const reg = errMod.erroresRegistrados();
  assert.deepEqual(reg.map((e) => e.codigo || e.status), ['SIN_RESPUESTA', 500], 'la sesion vencida no es un error del registro');
  const informe = errMod.textoInforme({ version: '1.6.1', equipo: errMod.describirEquipo('Mozilla/5.0 (Windows NT 10.0) Electron/38.2.0 Chrome/140'),
    seccion: 'Inventario', migraciones: { instaladas: 17, total: 18, siguiente: '20261014000000_inventario_por_keko.sql' }, errores: reg });
  for (const trozo of ['Habbo Inventario 1.6.1', 'Equipo: Windows · app de escritorio (Electron 38)', 'Sección abierta: Inventario',
    'Base de datos: 17 de 18 migraciones (falta 20261014000000_inventario_por_keko.sql)', 'GET ' + base + '/roto · 500',
    'Supabase: canceling statement due to statement timeout (57014)', 'Dónde: at listarCompras (backend/services/negocio.js:49:12)', '· sin respuesta']) {
    assert.ok(informe.includes(trozo), 'el informe dice: ' + trozo);
  }
  assert.ok(informe.indexOf('/roto') < informe.indexOf('/colgado'), 'del error mas reciente al mas antiguo');
  assert.equal(errMod.mensajeLegible('Minified React error #31; visit https://reactjs.org/docs/error-decoder.html?invariant=31&args[]=object%20with%20keys%20%7Braro%7D for the full message'),
    'Error al dibujar: un dato con formato inesperado (un objeto donde se esperaba texto o un número) — object with keys {raro} (React #31)', 'los errores cifrados de React se leen');
  assert.equal(errMod.mensajeLegible('Cannot read properties of undefined'), 'Cannot read properties of undefined');
  for (let i = 0; i < 40; i++) errMod.registrarError({ mensaje: 'x' + i });
  assert.equal(errMod.erroresRegistrados().length, 30, 'el registro guarda los 30 ultimos');
  errMod.limpiarErrores();
  // Donde fallo el servidor, sin la carpeta de instalacion (lleva el nombre del usuario).
  const errServidor = new Error('x');
  errServidor.stack = ['TypeError: boom',
    '    at pendientesPorFurni (C:\\Users\\Pepe\\AppData\\Local\\Programs\\Habbo Inventario\\resources\\app.asar\\backend\\services\\negocio.js:384:17)',
    '    at async /Applications/Habbo Inventario.app/Contents/Resources/app.asar/backend/routes/api.js:74:52'].join('\n');
  assert.equal(rastro(errServidor), 'at pendientesPorFurni (backend/services/negocio.js:384:17)\nat async backend/routes/api.js:74:52');
  ok('errores visibles: una peticion colgada o rota queda registrada con su detalle; el informe para copiar trae version, equipo, migraciones y cada error; el servidor dice donde fallo sin rutas personales');

  // ── URL del proyecto: el panel de Supabase a veces la muestra con /rest/v1/ ──
  const claveEjemplo = 'sb_publishable_' + 'x'.repeat(24);
  for (const [entrada, esperada] of [
    ['https://abcd1234.supabase.co/rest/v1/', 'https://abcd1234.supabase.co'],
    ['  https://abcd1234.supabase.co/  ', 'https://abcd1234.supabase.co'],
    ['https://abcd1234.supabase.co/auth/v1', 'https://abcd1234.supabase.co'],
    ['http://127.0.0.1:54321/rest/v1/', 'http://127.0.0.1:54321'],
  ]) {
    assert.equal(validarConfiguracion({ url: entrada, anonKey: claveEjemplo }).url, esperada, entrada);
  }
  const dirEnv = fs.mkdtempSync(path.join(os.tmpdir(), 'habbo-env-'));
  fs.writeFileSync(path.join(dirEnv, '.env'), `SUPABASE_URL=https://abcd1234.supabase.co/rest/v1/\nSUPABASE_ANON_KEY=${claveEjemplo}\n`);
  if (!process.env.SUPABASE_URL) assert.equal(leerConfiguracion({ raiz: null, dirDatos: dirEnv }).url, 'https://abcd1234.supabase.co', 'un .env ya guardado con /rest/v1/ tambien se corrige');
  fs.rmSync(dirEnv, { recursive: true, force: true });
  ok('URL del proyecto: acepta la que muestra el panel con /rest/v1/ (u otra ruta de servicio) y deja solo la base');

  // ── Ajustes → Conexion con SniperMercadillo: los mismos datos que pide el Sniper ──
  assert.deepEqual(datosParaSniper({ url: 'https://abcd1234.supabase.co', anonKey: claveEjemplo }), {
    url_proyecto: 'https://abcd1234.supabase.co',
    clave_publica: claveEjemplo,
    url_eventos: 'https://abcd1234.supabase.co/rest/v1/rpc/registrar_eventos_sniper',
    url_estado: 'https://abcd1234.supabase.co/rest/v1/rpc/estado_sniper',
  });
  assert.deepEqual(datosParaSniper({ url: 'local', anonKey: 'local' }), { url_proyecto: null, clave_publica: null, url_eventos: null, url_estado: null });
  assert.deepEqual(datosParaSniper(null).url_proyecto, null);
  ok('conexion del Sniper: la tarjeta da la URL del proyecto y la clave publica tal como las pide su ⚙️ Ajustes (la ruta completa queda para el ejemplo)');

  // ── Base: Postgres local con el esquema de Supabase y dos usuarios ──
  const clienteA = await crearClienteLocal();
  await clienteA.crearUsuario('ana@prueba.local', 'clave-ana');
  await clienteA.crearUsuario('beto@prueba.local', 'clave-beto');
  assert.equal((await clienteA.auth.signInWithPassword({ email: 'ana@prueba.local', password: 'clave-mala' })).error.message, 'Invalid login credentials');
  await clienteA.auth.signInWithPassword({ email: 'ana@prueba.local', password: 'clave-ana' });
  const anon = clienteA.comoAnon();
  ok('esquema de supabase/migrations instalado en Postgres local; login con usuario y contraseña');

  // ── Comision del mercadillo: la funcion de la interfaz y la de la base ──
  const comision = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'comision.js')).href);
  for (const [precio, com, neto] of [[2, 1, 1], [150, 4, 146], [2500, 58, 2442], [99999, 14500, 85499]]) {
    assert.equal(comision.calcularComision(precio), com, `comision de ${precio}`);
    assert.equal(comision.calcularGananciaNeta(precio, 0), neto, `neto de ${precio}`);
  }
  assert.equal(comision.calcularGananciaNeta(150, 100), 46);
  ok('comision exacta (JS): 2 -> 1 (neto 1), 150 -> 4 (neto 146), 2500 -> 58 (neto 2442), 99999 -> 14500 (neto 85499)');
  for (const [neto, lista] of [[1, 2], [146, 150], [2442, 2500], [85499, 99999]]) {
    assert.equal(comision.calcularPrecioLista(neto), lista, `precio de lista para recibir ${neto}`);
  }
  for (let n = 1; n <= 150000; n++) {
    const p = comision.calcularPrecioLista(n);
    if (p - comision.calcularComision(p) !== n || (p - 1) - comision.calcularComision(p - 1) >= n) assert.fail(`neto ${n}: lista ${p} no es la menor que lo deja exacto`);
  }
  ok('al reves (casilla "Ingresar precio neto"): 1 -> 2, 146 -> 150, 2442 -> 2500, 85499 -> 99999; exacto y el menor posible de 1 a 150.000');
  const barrido = (await clienteA.pg.query(
    'select p::int as p, public.comision_mercadillo(p)::int as c from generate_series(0, 200000) p order by p')).rows;
  assert.equal(barrido.length, 200001);
  for (const x of barrido) {
    if (x.c !== comision.calcularComision(x.p)) assert.fail(`SQL y JS difieren en ${x.p}: ${x.c} vs ${comision.calcularComision(x.p)}`);
  }
  const costos = [0, 0.5, 1, 24.84, 99.2, 146, 2442, 85499, 123456.7, 192080, 192081];
  for (let c = 3; c < 150000; c += 997) costos.push(c, c + 0.37);
  const minimos = (await clienteA.pg.query(
    'select c::float8 as c, public.precio_minimo_mercadillo(c)::float8 as p from unnest($1::numeric[]) c', [costos])).rows;
  assert.equal(minimos.length, costos.length);
  for (const x of minimos) {
    const js = comision.precioMinimoSinPerder(x.c);
    assert.equal(x.p, js, `precio minimo para costo ${x.c}`);
    if (js !== null && js > 0) {
      assert.ok(js - comision.calcularComision(js) >= x.c && (js - 1) - comision.calcularComision(js - 1) < x.c, `minimo exacto para ${x.c}`);
    }
  }
  assert.equal(comision.precioMinimoSinPerder(85499), 99999);
  assert.equal(comision.precioMinimoSinPerder(192081), null);
  ok('la base (comision_mercadillo) cobra lo mismo que la interfaz de 0 a 200.000 cr; precio minimo identico y exacto');

  const { app, negocio, furnidata, registro: registroApp, cerrar } = await crearApp({ dirDatos: dir, clienteFijo: clienteA, log: () => {} });
  assert.ok(furnidata.estado().disponible, 'El catalogo de Habbo.es deberia estar disponible');
  ok(`catalogo Habbo.es cargado (${furnidata.estado().total} furnis)`);

  // ── El catalogo se revisa solo cada vez que se abre la app ──
  if (fs.existsSync(path.join(dir, 'furnidata-es.json'))) {
    const dirCat = fs.mkdtempSync(path.join(os.tmpdir(), 'habbo-catalogo-'));
    fs.copyFileSync(path.join(dir, 'furnidata-es.json'), path.join(dirCat, 'furnidata-es.json'));
    const cat = crearServicioFurnidata({ dirDatos: dirCat });
    const est0 = await cat.iniciar();
    assert.ok(est0.disponible && est0.actualizando, 'con el catalogo guardado abre al instante y busca novedades en segundo plano');
    await cat.actualizar().catch(() => {});
    assert.equal(cat.estado().actualizando, false);
    cat.detener();
    ok('catalogo: al abrir la app se usa el guardado y se busca uno nuevo en segundo plano, sin pulsar nada');
  }

  // ── Seguridad: la clave anon no ve nada ──
  for (const t of ['furnis', 'compras', 'config', 'tokens_sniper', 'v_furnis', 'v_compras']) {
    const r = await anon.from(t).select('*');
    assert.equal(r.error && r.error.code, '42501', `anon no deberia leer ${t}`);
  }
  assert.equal((await anon.rpc('vender_lote', { p_id: 1 })).error.code, '42501');
  ok('la clave anon no puede leer ni una tabla ni usar las funciones de la app');

  // ── Nombres oficiales ──
  await rechaza(negocio.crearFurni({ nombre: 'Alas Brillante' }), /Quisiste decir "Alas Brillantes"/);
  const cara = await negocio.crearFurni({ nombre: 'cara con cicatrices' });
  assert.equal(cara.nombre, 'Cara con Cicatrices');
  assert.equal(cara.classname, 'clothing_r26_scarface');
  assert.equal(cara.estado, 'sin_compras');
  await rechaza(negocio.crearFurni({ nombre: 'Cara con Cicatrices' }), /ya esta en el Mercadillo/);
  ok('nombres oficiales de Habbo.es: sugiere, corrige y no deja repetir');

  // ── Lotes y calculos: lo que esta en mano solo tiene costo ──
  const lote = await negocio.crearCompra({ furni_id: cara.id, cantidad: 17, moneda_compra: 'creditos', precio_compra: 24 });
  await negocio.crearCompra({ nombre: 'Cara con Cicatrices', cantidad: 2, precio_compra: 32 });
  let f = await negocio.furniPorId(cara.id);
  assert.equal(f.stock, 19);
  assert.equal(f.inversion_cr, 17 * 24 + 2 * 32);
  assert.ok(cerca(f.costo_promedio_cr, 472 / 19));
  assert.equal(f.compra_min_cr, 24);
  assert.equal(f.compra_max_cr, 32);
  assert.equal(f.precio_minimo_cr, 26, 'a 25 la comision (1) deja 24 < 24,84: el minimo es 26');
  assert.equal(f.estado, 'en_venta');
  assert.equal(f.ganancia_esperada_cr, null, 'lo en mano no tiene ganancia esperada');
  assert.equal(f.en_perdida, false);
  const enManoCara = (await negocio.listarCompras()).filter((c) => c.furni_id === cara.id);
  assert.ok(enManoCara.every((c) => c.precio_venta_cr === null && c.ganancia_cr === null && c.margen === null && c.comision_cr === null),
    'un lote en mano no tiene precio, ganancia, margen ni comision');
  let r0 = await negocio.resumen();
  assert.equal(r0.publicado.ganancia_cr, 0);
  assert.equal(r0.en_mano.unidades, 19);
  assert.equal(r0.en_mano.costo_cr, 472);
  assert.equal(r0.datos.perdidas.length, 0);
  ok('lo en mano solo tiene costo: stock 19, costo promedio 24,84, compra mas barata/cara, precio minimo 26; sin ganancia esperada ni perdida');

  // ── La ganancia esperada sale SOLO de lo publicado ──
  await rechaza(negocio.publicarFurni(cara.id, {}), /Falta el precio de lista/);
  await negocio.publicarFurni(cara.id, { cantidad: 5, precio_lista: 30 });
  f = await negocio.furniPorId(cara.id);
  assert.equal(f.ganancia_esperada_cr, 5 * (29 - 24));
  assert.equal(f.comision_esperada_cr, 5);
  assert.equal(f.costo_publicado_cr, 24);
  assert.equal(f.en_perdida, false);
  assert.equal(comision.resumenPublicado((await negocio.listarCompras()).filter((c) => c.furni_id === cara.id)).ganancia, f.ganancia_esperada_cr);
  r0 = await negocio.resumen();
  assert.equal(r0.publicado.unidades, 5);
  assert.equal(r0.publicado.ganancia_cr, 25, 'solo lo publicado aporta ganancia esperada');
  assert.equal(r0.publicado.comision_cr, 5);
  assert.equal(r0.en_mano.unidades, 14);
  assert.equal(r0.stock.unidades, 19);
  assert.equal(r0.stock.costo_cr, 472);
  await negocio.retirarFurni(cara.id, {});
  await negocio.publicarFurni(cara.id, { cantidad: 2, precio_lista: 24 });
  f = await negocio.furniPorId(cara.id);
  assert.equal(f.ganancia_esperada_cr, 2 * (23 - 24));
  assert.equal(f.en_perdida, true, 'a 24 de lista entran 23: no cubre lo que costo');
  r0 = await negocio.resumen();
  assert.deepEqual(r0.datos.perdidas.map((x) => x.nombre), ['Cara con Cicatrices']);
  await negocio.retirarFurni(cara.id, {});
  assert.equal((await negocio.furniPorId(cara.id)).ganancia_esperada_cr, null);
  assert.equal((await negocio.compraPorId(lote.id)).cantidad, 17);
  ok('ganancia esperada, comision y perdida solo de lo publicado: 5 a 30 cr -> +25 (5 de comision); 2 a 24 cr -> perdida; al retirar desaparecen');

  // ── Venta parcial, precio congelado, reversion ──
  await rechaza(negocio.vender(lote.id, { cantidad: 5 }), /Falta el precio de venta/);
  const v = await negocio.vender(lote.id, { cantidad: 5, precio_venta: 30 });
  assert.equal(v.dividida, true);
  assert.equal(v.original.cantidad, 12);
  assert.equal(v.venta.cantidad, 5);
  assert.equal(v.venta.origen_id, lote.id);
  assert.equal(v.venta.precio_venta_real, 30);
  assert.equal(v.venta.ganancia_cr, 30);
  assert.equal((await negocio.furniPorId(cara.id)).n_compras, 2);
  ok('venta parcial: exige su precio (lo en mano no tiene uno); el lote de 17 queda en 12 y nace una fila "vendido" de 5 con el precio congelado');
  const r1 = await negocio.resumen();
  assert.equal(r1.vendido.retorno_cr, 150);
  assert.ok(cerca(r1.vendido.margen, 0.25));
  const rev = await negocio.revertirVenta(v.venta.id);
  assert.equal(rev.fusionada, true);
  assert.equal(rev.compra.cantidad, 17);
  ok('Resumen de ventas (ingresos 150, margen 25 %) y revertir devuelve las unidades');
  for (const c of await negocio.listarCompras()) await negocio.vender(c.id, { precio_venta: 40 });
  assert.equal((await negocio.furniPorId(cara.id)).estado, 'agotado');
  await rechaza(negocio.vender(lote.id), /ya esta vendido/);
  await rechaza(negocio.eliminarFurni(cara.id), /tiene 2 lote/);
  ok('vender todo deja "Agotado"; no deja vender dos veces ni borrar con lotes');

  // ── Lingos y tasa ──
  const corona = await negocio.crearFurni({ nombre: 'Corona de Oro de 24 kt' });
  const loteCorona = await negocio.crearCompra({ furni_id: corona.id, cantidad: 1, moneda_compra: 'lingos', precio_compra: 70 });
  await negocio.fijarTasa(60);
  assert.equal((await negocio.compraPorId(loteCorona.id)).precio_compra_cr, 4200);
  const ventaCorona = await negocio.vender(loteCorona.id, { moneda_venta: 'lingos', precio_venta: 100 });
  assert.equal(ventaCorona.venta.ganancia_cr, 1800);
  assert.ok(cerca(ventaCorona.venta.ganancia_lg, 30));
  await negocio.fijarTasa(50);
  ok('precios en Lingos se convierten con la tasa vigente (50 -> 60)');

  // ── Tokens de sniper y funcion registrar_eventos_sniper (clave anon) ──
  const tk = await negocio.crearToken('VPS de prueba 1');
  assert.match(tk.token, /^hbi_[\w-]{40,}$/);
  const lista = await negocio.listarTokens();
  assert.equal(lista.length, 1);
  assert.equal(lista[0].token, undefined);
  assert.equal(lista[0].hash, undefined);
  ok('token de sniper: se muestra una vez; en la base solo queda su huella');

  const sniper = (eventos, token = tk.token) => anon.rpc('registrar_eventos_sniper', { token_sniper: token, eventos });
  const velo = furnidata.porClase('seaside_ltd26_sanddragon');
  const sakura = furnidata.porClase('val15_sakura');
  const compraVelo = (id, cantidad, precio, extra = {}) => ({ tipo_evento: 'compra', id_externo: id, sprite_id: velo.sprite_id, cantidad, precio, moneda: 'creditos', hotel: 'es', ...extra });
  const publicarVelo = (id, cantidad, lista) => ({ tipo_evento: 'publicar', id_externo: id, sprite_id: velo.sprite_id, cantidad, precio_lista: lista, moneda: 'creditos', hotel: 'es' });
  const recuperarVelo = (id, cantidad) => ({ tipo_evento: 'recuperar', id_externo: id, sprite_id: velo.sprite_id, cantidad, hotel: 'es' });
  const leerLote = (id) => negocio.compraPorId(id);

  let r = await sniper([compraVelo('x', 1, 5)], 'hbi_falso');
  assert.equal(r.error.code, 'PT401');
  r = await sniper([compraVelo('x', 1, 5, { hotel: 'origins' })]);
  assert.equal(r.data.procesados, 0);
  assert.match(r.data.errores[0].error, /Solo se aceptan eventos de Habbo\.es/);
  ok('token falso: 401 · un evento de otro hotel (Origins) se rechaza sin frenar el envio');

  const server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((res) => server.once('listening', res));
  const puerto = server.address().port;
  try {
    // ── CICLO COMPLETO: compra -> publicacion parcial del lote -> recuperacion de 1 ──
    let aviso = esperarEvento(puerto, 'eventos-sniper');
    await new Promise((res) => setTimeout(res, 150));
    r = await sniper([compraVelo('cmp_1', 5, 300, { notas: 'Costo extra: 10 diamantes' })]);
    assert.equal(r.data.procesados, 1);
    const idCompra = r.data.eventos[0].compra_id;
    let ev = await aviso;
    assert.equal(ev.compras, 1);
    let l1 = await leerLote(idCompra);
    assert.equal(l1.nombre, 'Dragón Velo de Arena', 'el furni que llego solo con sprite_id recibe su nombre oficial');
    assert.equal(l1.cantidad, 5);
    assert.equal(l1.estado, 'comprado');
    assert.equal(l1.pendiente, true);
    assert.equal(l1.notas, 'Costo extra: 10 diamantes');

    r = await sniper([publicarVelo('pub_1', 3, 360)]);
    assert.equal(r.data.procesados, 1);
    assert.equal(r.data.eventos[0].cantidad, 3);
    assert.equal(r.data.eventos[0].faltante, 0);
    const p1 = await leerLote(r.data.eventos[0].lotes[0].lote_id);
    l1 = await leerLote(idCompra);
    assert.equal(l1.cantidad, 2);
    assert.equal(l1.estado, 'comprado');
    assert.equal(p1.estado, 'publicado');
    assert.equal(p1.cantidad, 3);
    assert.equal(p1.precio_lista, 360);
    assert.equal(p1.origen_id, idCompra);
    assert.equal(p1.pendiente, false);
    assert.equal(r.data.eventos[0].precio_lista, 360, 'la respuesta devuelve el precio de lista guardado');
    assert.equal(p1.comision_cr, 8);
    assert.equal(p1.ganancia_cr, comision.calcularGananciaNeta(360, 300) * 3);
    assert.equal(p1.ganancia_cr, (352 - 300) * 3);

    r = await sniper([recuperarVelo('rec_1', 1)]);
    assert.equal(r.data.procesados, 1);
    assert.equal((await leerLote(idCompra)).cantidad, 3);
    assert.equal((await leerLote(p1.id)).cantidad, 2);

    r = await sniper([compraVelo('cmp_1', 5, 300), publicarVelo('pub_1', 3, 360), recuperarVelo('rec_1', 1)]);
    assert.equal(r.data.duplicados, 3);
    assert.equal(r.data.procesados, 0);
    assert.equal((await leerLote(idCompra)).cantidad, 3);
    assert.equal((await leerLote(p1.id)).cantidad, 2);
    let fv = (await negocio.listarFurnis()).find((f) => f.nombre === 'Dragón Velo de Arena');
    assert.equal(fv.stock, 5);
    assert.equal(fv.unidades_publicadas, 2);
    assert.equal(fv.unidades_pendientes, 3);
    assert.equal(fv.sprite_id, velo.sprite_id);
    assert.equal(fv.precio_lista_actual, 360, 'el furni sin precio propio expone su precio de lista');
    assert.equal(fv.moneda_lista_actual, 'creditos');
    ok('CICLO: compra de 5 -> publica 3 (el lote se divide: 2 + 3 publicados a 360) -> recupera 1 (vuelve a su lote: 3 + 2); reintentos ignorados');

    // ── FIFO entre lotes, faltante y eventos sin stock ──
    r = await sniper([compraVelo('cmp_2', 2, 280)]);
    const idCompra2 = r.data.eventos[0].compra_id;
    r = await sniper([publicarVelo('pub_2', 4, 350)]);
    const lotes2 = r.data.eventos[0].lotes;
    assert.equal(r.data.eventos[0].cantidad, 4);
    assert.deepEqual(lotes2.map((x) => [x.cantidad, x.dividido]), [[3, false], [1, true]]);
    assert.equal(lotes2[0].lote_id, idCompra, 'FIFO: primero el lote mas antiguo, entero');
    assert.equal(lotes2[1].origen_id, idCompra2, 'luego una parte del siguiente');
    assert.equal((await leerLote(idCompra)).estado, 'publicado');
    assert.equal((await leerLote(idCompra2)).cantidad, 1);
    r = await sniper([publicarVelo('pub_3', 5, '350,0')]);
    assert.equal(r.data.eventos[0].cantidad, 1);
    assert.equal(r.data.eventos[0].precio_lista, 350, 'precio_lista como texto con coma decimal');
    assert.equal(r.data.eventos[0].faltante, 4);
    r = await sniper([publicarVelo('pub_4', 1, 350)]);
    assert.equal(r.data.procesados, 0);
    assert.match(r.data.errores[0].error, /No hay stock disponible/);
    r = await sniper([publicarVelo('pub_x', 1, 'tres')]);
    assert.match(r.data.errores[0].error, /precio_lista no es un numero valido/);
    r = await sniper([{ ...publicarVelo('pub_x', 1, 0), precio_lista: undefined }]);
    assert.match(r.data.errores[0].error, /Falta precio_lista/);
    r = await sniper([compraVelo('cmp_3', 1, 250)]);
    const idCompra3 = r.data.eventos[0].compra_id;
    r = await sniper([publicarVelo('pub_4', 1, 350)]);
    assert.equal(r.data.procesados, 1, 'un evento que fallo no quedo registrado: el reintento funciona');
    assert.equal((await leerLote(idCompra3)).estado, 'publicado');
    fv = (await negocio.listarFurnis()).find((f) => f.nombre === 'Dragón Velo de Arena');
    assert.equal(fv.unidades_publicadas, 8);
    assert.equal(fv.estado, 'publicado');
    assert.equal(fv.lista_min_cr, 350);
    assert.equal(fv.lista_max_cr, 360);
    ok('FIFO entre lotes (el mas antiguo primero), faltante informado, y un evento sin stock falla sin registrarse');

    // ── Lotes publicados en la app: la venta guarda lo que entra al monedero ──
    const venta = await negocio.vender(idCompra, { cantidad: 1 });
    assert.equal(venta.venta.precio_venta_real, 342, 'sin precio explicito: lista 350 - comision 8 = 342 netos');
    assert.equal(venta.venta.comision_venta, 8);
    assert.equal(venta.venta.comision_pagada_cr, 8);
    assert.equal(venta.venta.precio_lista, 350, 'la fila vendida conserva el precio de lista');
    assert.equal(venta.venta.ganancia_cr, comision.calcularGananciaNeta(350, 300));
    assert.equal(venta.venta.ganancia_cr, 42);
    const rv = await negocio.resumen();
    assert.equal(rv.vendido.comision_cr, 8);
    assert.equal((await negocio.furniPorId(venta.venta.furni_id)).comision_pagada_cr, 8);
    assert.equal((await negocio.revertirVenta(venta.venta.id)).compra.estado, 'publicado');
    assert.equal((await leerLote(idCompra)).cantidad, 3);
    for (const [precio, neto] of [[2, 1], [150, 146], [2500, 2442], [99999, 85499]]) {
      const v = await negocio.vender(idCompra, { cantidad: 1, precio_venta: precio });
      assert.equal(v.venta.precio_venta_real, neto, `vendido en el mercadillo a ${precio}: entran ${neto}`);
      assert.equal(v.venta.comision_venta, precio - neto);
      assert.equal(v.venta.ganancia_cr, comision.calcularGananciaNeta(precio, 300));
      await negocio.revertirVenta(v.venta.id);
    }
    const vLingos = await negocio.vender(idCompra, { cantidad: 1, moneda_venta: 'lingos', precio_venta: 8 });
    assert.equal(vLingos.venta.precio_venta_real, 8);
    assert.equal(vLingos.venta.comision_venta, null, 'en lingos no hay comision (intercambio directo)');
    await negocio.revertirVenta(vLingos.venta.id);
    const ventaTotal = await negocio.vender(idCompra3, {});
    assert.equal(ventaTotal.dividida, false);
    assert.equal(ventaTotal.venta.precio_venta_real, 342);
    const deshecha = await negocio.revertirVenta(idCompra3);
    assert.equal(deshecha.compra.estado, 'publicado');
    assert.equal(deshecha.compra.precio_venta_real, null);
    assert.equal(deshecha.compra.comision_venta, null, 'revertir borra la comision');
    ok('venta de lo publicado: guarda el NETO (350 -> 342; 2 -> 1, 150 -> 146, 2500 -> 2442, 99999 -> 85499) y la comision aparte; en lingos sin comision; revertir la limpia');

    // Una venta registrada antes de la migracion (precio bruto, sin comision) pasa a neto
    // al ejecutarla, una sola vez aunque se ejecute de nuevo.
    const vieja = await negocio.vender(idCompra, { cantidad: 1 });
    await clienteA.pg.query('update compras set precio_venta = 350, comision_venta = null where id = $1', [vieja.venta.id]);
    assert.equal((await leerLote(vieja.venta.id)).ganancia_cr, 50);
    const sqlVentaNeta = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20260930000000_venta_neta_mercadillo.sql'), 'utf8');
    await clienteA.pg.exec(sqlVentaNeta);
    await clienteA.pg.exec(sqlVentaNeta);
    // Las migraciones posteriores recrean vistas y funciones: se vuelven a aplicar encima.
    const dirMig = path.join(__dirname, '..', 'supabase', 'migrations');
    for (const m of fs.readdirSync(dirMig).filter((x) => x.endsWith('.sql') && x > '20260930000000_venta_neta_mercadillo.sql').sort()) {
      await clienteA.pg.exec(fs.readFileSync(path.join(dirMig, m), 'utf8'));
    }
    const corregida = await leerLote(vieja.venta.id);
    assert.equal(corregida.precio_venta_real, 342);
    assert.equal(corregida.comision_venta, 8);
    assert.equal(corregida.ganancia_cr, 42);
    const excelVendido = (await negocio.listarCompras()).find((c) => c.estado === 'vendido' && c.precio_lista === null);
    assert.equal(excelVendido.comision_venta, null, 'lo vendido desde un lote comprado no se toca');
    await negocio.revertirVenta(vieja.venta.id);
    assert.equal((await leerLote(idCompra)).cantidad, 3);
    ok('ventas antiguas desde Publicado: la migracion las pasa a neto (350 -> 342) una sola vez; las de lotes comprados no se tocan');
    await rechaza(negocio.actualizarCompra(idCompra, { cantidad: 9 }), /publicado en el mercadillo/);
    await rechaza(negocio.eliminarCompra(idCompra), /publicado en el mercadillo/);
    const res = await negocio.resumen();
    assert.equal(res.publicado.unidades, 8);
    assert.ok(res.stock.unidades >= 8);
    assert.equal(res.datos.furnis_publicados, 1);
    ok('lote publicado: no se edita ni se borra a mano y cuenta en el Resumen');

    // ── Furni que llega solo con sprite_id y ya existia sin sprite_id: se unen ──
    await negocio.crearCompra({ nombre: 'Árbol Sakura', cantidad: 2, precio_compra: 170 });
    aviso = esperarEvento(puerto, 'eventos-sniper');
    await new Promise((res2) => setTimeout(res2, 150));
    r = await sniper([{ tipo_evento: 'compra', id_externo: 'cmp_4', sprite_id: sakura.sprite_id, cantidad: 1, precio: 150, moneda: 'creditos', hotel: 'es' }]);
    assert.equal(r.data.procesados, 1);
    ev = await aviso;
    const furnis = await negocio.listarFurnis();
    const sak = furnis.filter((f) => f.nombre === 'Árbol Sakura');
    assert.equal(sak.length, 1);
    assert.equal(sak[0].stock, 3);
    assert.equal(sak[0].sprite_id, sakura.sprite_id);
    assert.equal(furnis.some((f) => /^Sprite \d+/.test(f.nombre)), false);
    ok('furni que llega solo con sprite_id: se une al que ya tenias (sin duplicados ni nombres provisionales)');
    const act = await negocio.activarPendientes({ furni_id: sak[0].id });
    assert.equal(act.activados, 1);
    ok('confirmar lo "por revisar" del Sniper lo pasa a en mano, sin pedir precio');

    // ── Publicar y retirar a mano (lo que ya estaba en el mercadillo, p. ej. del Excel) ──
    const lotesSak = (await negocio.listarCompras()).filter((c) => c.furni_id === sak[0].id && c.estado === 'comprado');
    const loteA = lotesSak.find((c) => c.fuente === 'manual');   // 2 und a 170
    const loteB = lotesSak.find((c) => c.fuente === 'sniper');   // 1 und a 150
    const pm = await negocio.publicarLote(loteA.id, { cantidad: 1, precio_lista: 200 });
    assert.equal(pm.dividida, true);
    assert.equal(pm.original.cantidad, 1);
    assert.equal(pm.publicado.estado, 'publicado');
    assert.equal(pm.publicado.publicado_por, 'manual');
    assert.equal(pm.publicado.precio_lista, 200);
    assert.equal(pm.publicado.moneda_lista, 'creditos');
    assert.equal(pm.publicado.origen_id, loteA.id);
    assert.equal(pm.publicado.ganancia_cr, comision.calcularGananciaNeta(200, 170));
    let rt = await negocio.retirarLote(pm.publicado.id);
    assert.equal(rt.fusionada, true);
    assert.equal((await leerLote(loteA.id)).cantidad, 2, 'retirar devuelve las unidades a su lote');
    const sinPrecio = await pedir(puerto, 'POST', `/api/compras/${loteA.id}/publicar`, { cuerpo: {} });
    assert.equal(sinPrecio.status, 400);
    assert.match(sinPrecio.json.error, /Falta el precio de lista/);
    const hp = await pedir(puerto, 'POST', `/api/compras/${loteA.id}/publicar`, { cuerpo: { precio_lista: 180 } });
    assert.equal(hp.status, 200);
    assert.equal(hp.json.dividida, false);
    assert.equal(hp.json.publicado.id, loteA.id);
    assert.equal(hp.json.publicado.precio_lista, 180);
    await rechaza(negocio.actualizarCompra(loteA.id, { cantidad: 9 }), /Retíralo primero/);
    await rechaza(negocio.eliminarCompra(loteA.id), /Retíralo primero/);
    await rechaza(negocio.publicarLote(loteA.id, { precio_lista: 10 }), /Solo se publica un lote comprado/);
    await rechaza(negocio.publicarLote(loteB.id, { cantidad: 5, precio_lista: 10 }), /Solo hay 1 unidad/);
    await rechaza(negocio.retirarLote(p1.id), /lo publicó el Sniper y su oferta sigue vigente/);
    ok('publicar a mano: exige precio de lista; una parte (el lote se divide) o todo; retirar lo devuelve; lo del Sniper con la oferta vigente no se retira desde la app');

    r = await sniper([{ tipo_evento: 'publicar', id_externo: 'pub_sak', sprite_id: sakura.sprite_id, cantidad: 1, precio_lista: 190, moneda: 'creditos', hotel: 'es' }]);
    assert.equal(r.data.procesados, 1);
    assert.equal((await leerLote(loteB.id)).publicado_por, 'sniper');
    r = await sniper([{ tipo_evento: 'recuperar', id_externo: 'rec_sak', sprite_id: sakura.sprite_id, cantidad: 1, hotel: 'es' }]);
    assert.equal(r.data.eventos[0].lotes[0].desde_lote, loteB.id, 'el Sniper recupera primero lo que publico el, aunque lo manual sea mas antiguo');
    assert.equal((await leerLote(loteA.id)).estado, 'publicado');
    const devueltoB = await leerLote(loteB.id);
    assert.equal(devueltoB.estado, 'comprado');
    assert.equal(devueltoB.publicado_por, null);
    const vm = await negocio.vender(loteA.id, { cantidad: 1 });
    assert.equal(vm.venta.precio_venta_real, 180 - comision.calcularComision(180), 'lo publicado a mano tambien se vende neto');
    assert.equal(vm.venta.publicado_por, 'manual');
    assert.equal((await negocio.revertirVenta(vm.venta.id)).compra.publicado_por, 'manual');
    rt = await negocio.retirarLote(loteA.id);
    assert.equal(rt.fusionada, false);
    assert.equal(rt.compra.estado, 'comprado');
    assert.equal(rt.compra.pendiente, false);
    assert.equal(rt.compra.precio_lista, null);
    ok('el Sniper recupera primero lo suyo; lo publicado a mano se vende neto, revertir lo deja publicado y retirar lo vuelve a Comprado');

    // ── Publicar el furni completo: todas sus unidades en mano, de todos sus lotes (FIFO) ──
    r = await sniper([{ tipo_evento: 'compra', id_externo: 'cmp_sak2', sprite_id: sakura.sprite_id, cantidad: 1, precio: 140, moneda: 'creditos', hotel: 'es' }]);
    assert.equal(r.data.procesados, 1);
    const lotesDeSak = async (estado) => (await negocio.listarCompras()).filter((c) => c.furni_id === sak[0].id && c.estado === estado);
    const pf = await negocio.publicarFurni(sak[0].id, { precio_lista: 210 });
    assert.equal(pf.cantidad, 3, 'las 3 und en mano; la "por revisar" del Sniper no entra');
    assert.equal(pf.en_mano, 0);
    assert.deepEqual(pf.lotes.map((x) => [x.lote_id, x.cantidad, x.dividido]), [[loteA.id, 2, false], [loteB.id, 1, false]]);
    assert.deepEqual((await lotesDeSak('comprado')).map((c) => c.pendiente), [true], 'en Comprado solo queda lo por revisar');
    const pubSak = await lotesDeSak('publicado');
    assert.ok(pubSak.every((c) => c.publicado_por === 'manual'));
    const rp = comision.resumenPublicado(pubSak);
    assert.equal(rp.unidades, 3);
    assert.equal(rp.manual, 3);
    assert.equal(rp.listaMin, 210);
    assert.equal(rp.ganancia, pubSak.reduce((s, c) => s + c.ganancia_cr, 0), 'el resumen del Mercadillo coincide con la vista de la base');
    assert.equal(rp.ganancia, comision.calcularGananciaNeta(210, 170) * 2 + comision.calcularGananciaNeta(210, 150));
    for (const c of pubSak) await negocio.retirarLote(c.id);
    const pf2 = await negocio.publicarFurni(sak[0].id, { cantidad: 1, precio_lista: 210 });
    assert.equal(pf2.en_mano, 2);
    assert.equal(pf2.lotes[0].origen_id, loteA.id, 'publicar menos divide el lote mas antiguo');
    assert.equal((await leerLote(loteA.id)).cantidad, 1);
    await negocio.retirarLote(pf2.lotes[0].lote_id);
    assert.equal((await leerLote(loteA.id)).cantidad, 2);
    await rechaza(negocio.publicarFurni(sak[0].id, { cantidad: 9, precio_lista: 5 }), /Solo tienes 3 unidad/);
    const hf = await pedir(puerto, 'POST', `/api/furnis/${sak[0].id}/publicar`, { cuerpo: { precio_lista: 205 } });
    assert.equal(hf.status, 200);
    assert.equal(hf.json.cantidad, 3);
    for (const c of await lotesDeSak('publicado')) await negocio.retirarLote(c.id);
    await negocio.activarPendientes({ furni_id: sak[0].id });
    assert.equal((await lotesDeSak('comprado')).reduce((s, c) => s + c.cantidad, 0), 4);
    ok('publicar el furni completo: toma sus unidades en mano de todos sus lotes (FIFO) y sale de Comprado; lo "por revisar" no entra; publicar menos divide el lote');

    // ── Desde el Mercadillo: vender y retirar lo publicado de un furni (FIFO, por precio de lista) ──
    const repartoLotes = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'lotes.js')).href);
    const loteC = (await negocio.listarCompras()).find((c) => c.id_externo === 'cmp_sak2');
    await negocio.publicarFurni(sak[0].id, { cantidad: 3, precio_lista: 210 });   // lotes A (2) y B (1)
    await negocio.publicarFurni(sak[0].id, { cantidad: 1, precio_lista: 250 });   // lote C
    const gruposSak = repartoLotes.gruposPorPrecioLista(await lotesDeSak('publicado'));
    assert.deepEqual(gruposSak.map((g) => [g.precio_lista, g.unidades]), [[210, 3], [250, 1]]);
    const previsto = repartoLotes.repartirFifo(gruposSak[0].lotes, 2).map((t) => [t.lote.id, t.toma]);
    assert.deepEqual(previsto, [[loteA.id, 2]]);
    const vf = await negocio.venderFurni(sak[0].id, { cantidad: 2, precio_lista: 210 });
    assert.deepEqual(vf.ventas.map((v) => [v.lote_id, v.cantidad]), previsto, 'la base toma los mismos lotes que muestra el modal');
    assert.equal(vf.ventas[0].precio_venta, 210 - comision.calcularComision(210), 'se guarda el neto');
    await rechaza(negocio.venderFurni(sak[0].id, { cantidad: 2, precio_lista: 210 }), /Solo hay 1 unidad/);
    const vf2 = await negocio.venderFurni(sak[0].id, { cantidad: 1, precio_venta: 230 });
    assert.equal(vf2.ventas[0].lote_id, loteB.id, 'sin precio de lista: FIFO sobre todo lo publicado');
    assert.equal(vf2.ventas[0].precio_venta, 230 - comision.calcularComision(230));
    const hv = await pedir(puerto, 'POST', `/api/furnis/${sak[0].id}/vender`, { cuerpo: { cantidad: 1, precio_lista: 250 } });
    assert.equal(hv.status, 200);
    assert.equal(hv.json.ventas[0].lote_id, loteC.id);
    for (const v of [...vf.ventas, ...vf2.ventas, ...hv.json.ventas]) await negocio.revertirVenta(v.venta_id);
    assert.equal((await lotesDeSak('publicado')).reduce((s, c) => s + c.cantidad, 0), 4);
    ok('Vendido desde el Mercadillo: elige el precio de lista y vende FIFO (los mismos lotes que muestra el modal), guardando el neto');

    let rf = await negocio.retirarFurni(sak[0].id, { cantidad: 1, precio_lista: 210 });
    assert.deepEqual(rf.lotes.map((x) => [x.desde_lote, x.cantidad]), [[loteA.id, 1]]);
    assert.equal((await leerLote(loteA.id)).cantidad, 1, 'retirar una parte divide el lote');
    assert.equal((await leerLote(rf.lotes[0].hacia_lote)).estado, 'comprado');
    rf = await negocio.retirarFurni(sak[0].id, {});
    assert.equal(rf.cantidad, 3);
    assert.equal((await lotesDeSak('publicado')).length, 0);
    assert.equal((await lotesDeSak('comprado')).reduce((s, c) => s + c.cantidad, 0), 4);
    const hr = await pedir(puerto, 'POST', `/api/furnis/${fv.id}/retirar`, { cuerpo: {} });
    assert.equal(hr.status, 400);
    assert.match(hr.json.error, /publicó el Sniper/);
    ok('Retirar desde el Mercadillo: solo lo publicado por ti, FIFO y por precio de lista; una parte divide el lote; lo del Sniper no');

    // ── Venta manual de lo que esta en mano (tradeo, o venta desde un keko sin Sniper) ──
    const loteX = (await lotesDeSak('comprado')).find((c) => c.origen_id === loteA.id);
    const vm1 = await negocio.venderEnMano(sak[0].id, { cantidad: 2, precio: 3, moneda: 'lingos' });
    assert.deepEqual(vm1.ventas.map((v) => [v.lote_id, v.cantidad]), [[loteA.id, 1], [loteB.id, 1]], 'FIFO entre los lotes en mano');
    assert.equal(vm1.comision, null);
    const vendida1 = await leerLote(vm1.ventas[0].venta_id);
    assert.equal(vendida1.precio_venta_real, 3);
    assert.equal(vendida1.moneda_venta_real, 'lingos');
    assert.equal(vendida1.comision_venta, null);
    assert.equal(vendida1.ganancia_cr, 3 * 50 - 170, 'tradeo en lingos: sin comision, a la tasa vigente');
    const vm2 = await negocio.venderEnMano(sak[0].id, { cantidad: 1, precio: 200, mercadillo: true, lote_id: loteX.id });
    assert.equal(vm2.ventas[0].lote_id, loteX.id, 'de un lote concreto');
    const vendida2 = await leerLote(vm2.ventas[0].venta_id);
    assert.equal(vendida2.precio_venta_real, 200 - comision.calcularComision(200), 'en el mercadillo de otro keko: se guarda el neto');
    assert.equal(vendida2.comision_venta, comision.calcularComision(200));
    await rechaza(negocio.venderEnMano(sak[0].id, { cantidad: 1, precio: 5, moneda: 'lingos', mercadillo: true }), /cobra en creditos/);
    await rechaza(negocio.venderEnMano(sak[0].id, { cantidad: 5, precio: 5 }), /Solo tienes 1 unidad/);
    await rechaza(negocio.venderEnMano(fv.id, { cantidad: 1, precio: 5, lote_id: idCompra }), /no esta en mano/);
    const hvm = await pedir(puerto, 'POST', `/api/furnis/${sak[0].id}/vender-en-mano`, { cuerpo: { cantidad: 1, precio: 180 } });
    assert.equal(hvm.status, 200);
    assert.equal(hvm.json.ventas[0].lote_id, loteC.id);
    for (const v of [...vm1.ventas, ...vm2.ventas, ...hvm.json.ventas]) await negocio.revertirVenta(v.venta_id);
    const enManoFinal = await lotesDeSak('comprado');
    assert.equal(enManoFinal.reduce((s, c) => s + c.cantidad, 0), 4);
    assert.ok(enManoFinal.every((c) => c.comision_venta === null && c.precio_venta_real === null));
    ok('venta manual (tradeo u otro keko): FIFO o de un lote; tradeo sin comision (creditos o lingos), mercadillo guarda el neto; revertir la deshace');

    // ── Numero de serie de los LTD ──
    const trono = await negocio.crearCompra({ nombre: 'Trono Dragón', cantidad: 1, precio_compra: 500, numero_ltd: '#45' });
    assert.equal(trono.numero_ltd, 45);
    await rechaza(negocio.crearCompra({ nombre: 'Trono Dragón', cantidad: 2, precio_compra: 500, numero_ltd: 46 }), /Un LTD es una sola unidad/);
    await rechaza(negocio.crearCompra({ nombre: 'Trono Dragón', cantidad: 1, precio_compra: 500, numero_ltd: 'abc' }), /numero LTD/);
    r = await sniper([compraVelo('cmp_ltd', 1, 900, { numero_ltd: '#77' })]);
    assert.equal(r.data.procesados, 1);
    assert.equal(r.data.eventos[0].numero_ltd, 77);
    const loteLtd = await leerLote(r.data.eventos[0].compra_id);
    assert.equal(loteLtd.numero_ltd, 77, 'v_compras expone el numero LTD');
    r = await sniper([compraVelo('cmp_ltd2', 2, 900, { numero_ltd: 78 }), compraVelo('cmp_ltd3', 1, 900, { numero_ltd: 'setenta' })]);
    assert.equal(r.data.procesados, 0);
    assert.match(r.data.errores[0].error, /Un LTD es una sola unidad/);
    assert.match(r.data.errores[1].error, /numero_ltd no valido/);
    await negocio.activarPendientes({ compra_ids: [loteLtd.id] });
    ok('numero LTD: en la compra manual ("#45") y en la del Sniper (numero_ltd "#77"); un LTD es una sola unidad; numeros invalidos se rechazan');

    const tres = await negocio.crearCompra({ nombre: 'Trono Dragón', cantidad: 3, precio_compra: 480 });
    let al = await negocio.asignarLtd(tres.id, '#12');
    assert.equal(al.separado, true, 'un lote de 3 en mano separa una unidad con el numero');
    assert.equal(al.lote.numero_ltd, 12);
    assert.equal(al.lote.cantidad, 1);
    assert.equal(al.lote.origen_id, null);
    assert.equal((await leerLote(tres.id)).cantidad, 2);
    al = await negocio.asignarLtd(al.lote.id, 13);
    assert.equal(al.separado, false);
    assert.equal(al.lote.numero_ltd, 13);
    al = await negocio.asignarLtd(al.lote.id, null);
    assert.equal(al.lote.numero_ltd, null);
    const hl = await pedir(puerto, 'PUT', `/api/compras/${al.lote.id}/ltd`, { cuerpo: { numero_ltd: 14 } });
    assert.equal(hl.status, 200);
    assert.equal(hl.json.lote.numero_ltd, 14);
    await rechaza(negocio.asignarLtd(p1.id, 5), /no esta en mano/);
    const vTrono = await negocio.vender(tres.id, { cantidad: 1, precio_venta: 600 });
    await negocio.asignarLtd(tres.id, 20);
    const rvTrono = await negocio.revertirVenta(vTrono.venta.id);
    assert.equal(rvTrono.fusionada, false, 'la venta deshecha no se une a un lote con numero LTD');
    assert.deepEqual([(await leerLote(tres.id)).numero_ltd, (await leerLote(tres.id)).cantidad], [20, 1]);
    await negocio.publicarLote(trono.id, { precio_lista: 1000 });
    const pubTrono = (await negocio.listarCompras()).filter((c) => c.furni_id === trono.furni_id && c.estado === 'publicado');
    assert.deepEqual(comision.resumenPublicado(pubTrono).ltds, [45], 'el Mercadillo sabe que LTD estan publicados');
    await negocio.retirarLote(trono.id);
    assert.equal((await leerLote(trono.id)).numero_ltd, 45, 'publicar y retirar conserva el numero');
    ok('asignar numero LTD: separa una unidad de un lote en mano, cambia o quita; lo publicado de varias no; un lote numerado no se fusiona al revertir y conserva su numero');

    // ── Auditoria del inventario de Habbo (por keko), con un usuario aparte ──
    await clienteA.crearUsuario('caro@prueba.local', 'clave-caro');
    const clienteC = clienteA.comoAnon();
    await clienteC.auth.signInWithPassword({ email: 'caro@prueba.local', password: 'clave-caro' });
    const conexC = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: clienteC });
    await conexC.iniciar();
    const negC = crearServicioNegocio({ conexion: conexC, furnidata });
    const veloC = await negC.crearCompra({ nombre: 'Dragón Velo de Arena', cantidad: 3, precio_compra: 700 });
    const caraC = await negC.crearCompra({ nombre: 'Cara con Cicatrices', cantidad: 2, precio_compra: 30, keko: 'KekoC' });
    const tronoC = await negC.crearCompra({ nombre: 'Trono Dragón', cantidad: 1, precio_compra: 500, numero_ltd: 45, keko: 'KekoC' });
    assert.deepEqual([veloC.keko, caraC.keko], [null, 'KekoC'], 'la compra manual guarda su keko (o queda sin asignar)');
    const spr = async (lote) => { const f = await negC.furniPorId(lote.furni_id); assert.ok(f.sprite_id, 'crear_compra guarda el sprite del catalogo'); return { sprite_id: f.sprite_id, tipo: f.tipo }; };
    const sV = await spr(veloC); const sCa = await spr(caraC); const sT = await spr(tronoC);
    const deco = furnidata.porClase('val15_sakura');
    const tkC = await negC.crearToken('VPS de prueba C');
    const anonC = clienteA.comoAnon();
    const enviarInv = (inventario) => anonC.rpc('auditar_inventario', { token_sniper: tkC.token, keko: 'KekoC', hotel: 'es', inventario });
    r = await enviarInv([{ ...sV, cantidad: 5 }, { ...sCa }, { ...sT, numero_ltd: '#46' },
      { sprite_id: deco.sprite_id, tipo: deco.tipo, cantidad: 40 }, { nombre: 'No existe' }]);
    assert.equal(r.error, null);
    assert.deepEqual([r.data.furnis, r.data.unidades, r.data.errores.length], [4, 47, 1]);
    let audC = await negC.auditoria();
    const filaC = (sp) => audC.filas.find((x) => x.sprite_id === sp.sprite_id && x.tipo === sp.tipo);
    assert.equal(audC.keko, 'KekoC');
    assert.deepEqual([filaC(sV).categoria, filaC(sV).diferencia, filaC(sV).sin_asignar], ['sobrante', 5, 3]);
    assert.deepEqual([filaC(sCa).categoria, filaC(sCa).diferencia], ['faltante', -1]);
    assert.deepEqual([filaC(sT).categoria, filaC(sT).ltds_faltantes, filaC(sT).ltds_nuevos, filaC(sT).lotes_ltd_faltantes[0].lote_id], ['ltd', [45], [46], tronoC.id]);
    const decoC = filaC({ sprite_id: deco.sprite_id, tipo: deco.tipo });
    assert.deepEqual([decoC.categoria, decoC.diferencia, decoC.catalogo.nombre], ['no_registrado', 40, deco.nombre]);
    ok('auditoria: el Sniper envia el inventario de su keko (por sprite o nombre; errores aparte) y la app ve sobrantes, faltantes, LTD con otro numero y furnis sin registrar');

    await negC.moverAKeko({ furni_id: veloC.furni_id, cantidad: 3, desde: null, hacia: 'KekoC' });
    await negC.entradaAuditoria({ furni_id: veloC.furni_id, cantidad: 2, precio: 650, moneda: 'creditos', keko: 'KekoC' });
    await negC.venderEnMano(caraC.furni_id, { cantidad: 1, precio: 45, moneda: 'creditos', keko: 'KekoC' });
    await negC.asignarLtd(tronoC.id, 46);
    await negC.excluirDeAuditoria({ keko: 'KekoC', sprite_id: deco.sprite_id, tipo: deco.tipo, unidades: 40, habbo: 40, app: 0 });
    audC = await negC.auditoria('KekoC');
    assert.deepEqual([audC.filas.length, audC.resumen.coinciden, audC.resumen.excluidos], [0, 3, 1], 'todo resuelto');
    assert.equal((await negC.resumenAuditoria()).pendientes, 0);
    ok('auditoria: se resuelve asignando lo sin keko, con una entrada a costo, una venta desde ese keko, corrigiendo el LTD y quitando la decoracion');

    await negC.moverAKeko({ furni_id: caraC.furni_id, cantidad: 1, desde: 'KekoC', hacia: 'KekoD' });
    audC = await negC.auditoria('KekoC');
    assert.deepEqual([filaC(sCa).diferencia, filaC(sCa).otros], [1, [{ keko: 'KekoD', unidades: 1, auditado: false, faltan: 0 }]],
      'lo movido a otro keko sale en «otros», pero sin Sniper ni foto no hay evidencia (se elige a mano)');
    await negC.moverAKeko({ furni_id: caraC.furni_id, cantidad: 1, desde: 'KekoD', hacia: 'KekoC' });
    r = await enviarInv([{ ...sV, cantidad: 5 }, { ...sCa }, { ...sT, ltds: [46] }, { sprite_id: deco.sprite_id, tipo: deco.tipo, cantidad: 41 }]);
    audC = await negC.auditoria('KekoC');
    const sak2 = filaC({ sprite_id: deco.sprite_id, tipo: deco.tipo });
    assert.deepEqual([sak2.categoria, sak2.diferencia, sak2.exclusion_vencida], ['no_registrado', 41, true], 'si llega otra unidad, la exclusion se cae y se decide de nuevo');
    await negC.entradaAuditoria({ sprite_id: deco.sprite_id, tipo: deco.tipo, cantidad: 41, precio: 0, keko: 'KekoC' });
    await negC.excluirDeAuditoria({ keko: 'KekoC', sprite_id: deco.sprite_id, tipo: deco.tipo, unidades: 0 });
    await negC.darDeBaja({ furni_id: veloC.furni_id, cantidad: 1, keko: 'KekoC' });
    audC = await negC.auditoria('KekoC');
    assert.deepEqual(audC.filas.map((x) => [x.sprite_id, x.categoria, x.diferencia]), [[sV.sprite_id, 'sobrante', 1]], 'la baja borra unidades; el furni no registrado se agrego con su sprite y ya coincide');
    await negC.entradaAuditoria({ furni_id: veloC.furni_id, cantidad: 1, precio: 700, keko: 'KekoC' });
    r = await anonC.rpc('registrar_eventos_sniper', { token_sniper: tkC.token, eventos: [{ tipo_evento: 'compra', id_externo: 'aud_1', ...sV, cantidad: 1, precio: 600, hotel: 'es' }] });
    assert.equal((await negC.compraPorId(r.data.eventos[0].compra_id)).keko, 'KekoC', 'lo que compra el sniper queda en su keko');
    ok('auditoria: otro keko (mover y volver), la exclusion se cae si cambia la cantidad, alta de un furni no registrado, baja, y las compras del sniper heredan su keko');

    assert.equal((await anonC.rpc('auditoria_inventario', { p_keko: 'KekoC' })).error.code, '42501');
    assert.equal((await anonC.from('inventario_habbo').select('keko').limit(1)).error.code, '42501');
    assert.equal((await anonC.rpc('auditar_inventario', { token_sniper: 'hbi_falso', keko: 'KekoC', hotel: 'es', inventario: [] })).error.code, 'PT401');
    assert.match((await anonC.rpc('auditar_inventario', { token_sniper: tkC.token, keko: 'KekoC', hotel: 'origins', inventario: [] })).error.message, /Habbo\.es/);
    await rechaza(negocio.auditoria('KekoC'), /No hay inventario del keko KekoC/);
    ok('auditoria: la clave anon no la lee, token falso 401, solo Habbo.es, y cada usuario ve solo sus kekos');
    await negC.crearCompra({ furni_id: caraC.furni_id, cantidad: 1, precio_compra: 30 });
    audC = await negC.auditoria('KekoC');
    assert.deepEqual([filaC(sCa).categoria, filaC(sCa).sin_asignar], ['sin_keko', 1], 'una unidad sin keko que aqui no hace falta se muestra aparte');
    await negC.moverAKeko({ furni_id: caraC.furni_id, cantidad: 1, desde: null, hacia: 'KekoE' });
    audC = await negC.auditoria('KekoC');
    assert.equal(filaC(sCa), undefined);
    ok('auditoria: las unidades sin keko que sobran aparecen aparte y se mueven al keko donde estan');
    assert.equal((await negC.listarTokens()).find((t) => t.id === tkC.id).keko, 'KekoC', 'la tabla de tokens muestra el keko que aprendio cada sniper');

    // ── Kekos manuales (migracion 20261008000000) ──
    let kk = await negC.listarKekos();
    const nombresK = (origen) => kk.kekos.filter((k) => k.origen === origen).map((k) => k.nombre);
    assert.equal(kk.disponible, true);
    assert.deepEqual([nombresK('sniper'), nombresK('manual')], [['KekoC'], ['KekoD', 'KekoE']],
      'el keko del sniper se detecta; lo escrito en «¿En que keko estan?» de la Auditoria queda como manual');
    assert.deepEqual(kk.kekos.find((k) => k.nombre === 'KekoC').snipers, ['VPS de prueba C']);
    const bodega = await negC.crearKeko('  MiBodega ');
    assert.equal(bodega.nombre, 'MiBodega');
    await rechaza(negC.crearKeko('mibodega'), /Ya tienes un keko llamado «MiBodega»/);
    await rechaza(negC.crearKeko('kekoc'), /ya es el keko de uno de tus snipers/);
    await rechaza(negC.crearKeko('x'.repeat(61)), /entre 1 y 60/);
    // Antes, una compra manual sin keko salia como «Sin keko asignado» en la auditoria del sniper.
    const enBodega = await negC.crearCompra({ furni_id: caraC.furni_id, cantidad: 2, precio_compra: 30, keko: 'MiBodega' });
    audC = await negC.auditoria('KekoC');
    assert.equal(filaC(sCa), undefined, 'lo de la bodega no ensucia la auditoria del sniper');
    kk = await negC.listarKekos();
    assert.equal(kk.kekos.find((k) => k.nombre === 'MiBodega').en_mano, 2);
    ok('kekos manuales: se crean (sin repetir ni pisar el de un sniper) y una compra manual en la bodega no sale en la auditoria del sniper');

    let ren = await negC.renombrarKeko(bodega.id, 'Bodega Principal');
    assert.deepEqual([ren.antes, ren.nombre, ren.lotes], ['MiBodega', 'Bodega Principal', 1]);
    assert.equal((await negC.compraPorId(enBodega.id)).keko, 'Bodega Principal', 'renombrar lleva sus lotes');
    await rechaza(negC.renombrarKeko(bodega.id, 'kekod'), /Ya tienes un keko llamado «KekoD»/);
    await rechaza(negC.renombrarKeko(bodega.id, 'KekoC'), /es el keko de uno de tus snipers/);
    ren = await negC.renombrarKeko(bodega.id, 'bodega principal');
    assert.equal(ren.nombre, 'bodega principal', 'cambiar solo las mayusculas se permite');
    await rechaza(negC.borrarKeko(bodega.id), /todavía tiene 2 unidad/);

    await negC.crearCompra({ furni_id: veloC.furni_id, cantidad: 3, precio_compra: 650 });
    await negC.crearCompra({ furni_id: tronoC.furni_id, cantidad: 1, precio_compra: 480 });
    const sueltos = async () => (await negC.listarCompras()).filter((c) => c.estado === 'comprado' && !c.keko)
      .map((c) => [c.furni_id, c.cantidad]).sort((a, b) => a[0] - b[0]);
    const enKeko = async (keko, furniId) => (await negC.listarCompras())
      .filter((c) => c.estado === 'comprado' && c.keko === keko && c.furni_id === furniId).reduce((s, c) => s + c.cantidad, 0);
    const sueltosAntes = await sueltos();
    assert.deepEqual(sueltosAntes, [[veloC.furni_id, 3], [tronoC.furni_id, 1]].sort((a, b) => a[0] - b[0]));
    const asg = await negC.asignarSinKeko({ hacia: 'KekoD', items: [{ furni_id: veloC.furni_id, cantidad: 2 }] });
    assert.deepEqual([asg.hacia, asg.unidades, asg.furnis], ['KekoD', 2, 1]);
    assert.equal(await enKeko('KekoD', veloC.furni_id), 2);
    await rechaza(negC.asignarSinKeko({ hacia: 'bodega principal', items: [{ furni_id: tronoC.furni_id, cantidad: 1 }, { furni_id: veloC.furni_id, cantidad: 5 }] }), /Solo hay 1 unidad/);
    assert.deepEqual((await sueltos()).find((x) => x[0] === tronoC.furni_id), [tronoC.furni_id, 1], 'todo o nada: si un furni no alcanza, no se mueve ninguno');
    await rechaza(negC.asignarSinKeko({ hacia: 'KekoD', items: [] }), /Marca al menos un furni/);
    await negC.asignarSinKeko({ hacia: 'Tradeos', items: [{ furni_id: veloC.furni_id, cantidad: 1 }, { furni_id: tronoC.furni_id, cantidad: 1 }] });
    assert.deepEqual(await sueltos(), [], 'ya no queda nada sin keko');
    kk = await negC.listarKekos();
    assert.ok(kk.kekos.some((k) => k.nombre === 'Tradeos' && k.origen === 'manual' && k.en_mano === 2), 'un keko de destino nuevo queda registrado como manual');

    const veloEnC = await enKeko('KekoC', veloC.furni_id);
    await negC.venderEnMano(veloC.furni_id, { cantidad: 2, precio: 800, keko: 'KekoD' });
    await rechaza(negC.venderEnMano(veloC.furni_id, { cantidad: 1, precio: 800, keko: 'KekoD' }), /en el keko KekoD/);
    assert.equal(await enKeko('KekoC', veloC.furni_id), veloEnC, 'la venta desde un keko no toca las unidades de otro');
    await negC.moverAKeko({ furni_id: caraC.furni_id, cantidad: 2, desde: 'bodega principal', hacia: 'KekoD' });
    await negC.borrarKeko(bodega.id);
    assert.ok(!(await negC.listarKekos()).kekos.some((k) => k.nombre === 'bodega principal'));
    ok('kekos manuales: renombrar lleva sus lotes, borrar exige que no le queden unidades, lo sin keko se asigna por furni (todo o nada) y la venta sale solo del keko elegido');

    // ── Costos del Sniper en la auditoria (migracion 20261009000000) ──
    const veloK = await enKeko('KekoC', veloC.furni_id);
    const deco2 = furnidata.porClase('statue_dragon');
    r = await enviarInv([
      { ...sV, cantidad: veloK + 3, costo_unidad: 25, unidades_con_costo: veloK + 2, costo_medio: true },
      { sprite_id: deco2.sprite_id, tipo: deco2.tipo, cantidad: 1, costo_unidad: 10 },
      { sprite_id: deco2.sprite_id, tipo: deco2.tipo, cantidad: 1, costo_unidad: '20' },
      { sprite_id: deco.sprite_id, tipo: deco.tipo, cantidad: 4, costo_unidad: -5, unidades_con_costo: 2 },
      { ...sCa, cantidad: 1 }, { ...sT, numero_ltd: 46 },
    ]);
    assert.equal(r.error, null);
    assert.equal(r.data.con_costo, 2, 'la respuesta cuenta los furnis que traen costo');
    audC = await negC.auditoria('KekoC');
    const costoDe = (sp) => { const x = filaC(sp); return x && [x.categoria, x.diferencia, x.costo_unidad, x.unidades_con_costo, x.costo_medio]; };
    assert.deepEqual(costoDe(sV), ['sobrante', 3, 25, veloK + 2, true], 'el sobrante trae el costo que conoce el Sniper');
    assert.deepEqual(costoDe({ sprite_id: deco2.sprite_id, tipo: deco2.tipo }), ['no_registrado', 2, 15, 2, true],
      'un elemento por unidad: se suman las unidades con costo y el costo es el promedio (medio si no coinciden)');
    assert.deepEqual(costoDe({ sprite_id: deco.sprite_id, tipo: deco.tipo }).slice(2), [null, null, null], 'un costo invalido se ignora sin perder el furni');
    const costos = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'costos.js')).href);
    assert.deepEqual(costos.tramosDelSniper(filaC(sV)), [{ costo: 25, unidades: 2, medio: true }], 'sobran 3 y el Sniper conoce 2: se proponen 2 a ese costo');
    await negC.entradaAuditoria({ furni_id: veloC.furni_id, cantidad: 2, precio: 25, keko: 'KekoC' });
    audC = await negC.auditoria('KekoC');
    assert.deepEqual([filaC(sV).diferencia, costos.tramosDelSniper(filaC(sV))], [1, []], 'registradas esas 2, la que sigue sobrando ya no lleva costo');
    assert.deepEqual(costos.tramosDelSniper({ diferencia: 2, app: 0, costo_unidad: null, unidades_con_costo: null }), []);
    assert.equal(costos.textoCosto(3.4), '3,4');
    ok('costos del Sniper: la foto guarda y devuelve el costo (promedio y medio si hay varios; lo invalido se ignora) y la entrada lo propone solo para las unidades que el Sniper conoce');

    // ── Costos por tramo (migracion 20261010000000): un elemento por cada precio de compra ──
    const sD2 = { sprite_id: deco2.sprite_id, tipo: deco2.tipo };
    const d2 = filaC(sD2);
    assert.deepEqual(d2.costos.map((t) => [t.costo_unidad, t.unidades, t.costo_medio]), [[10, 1, false], [20, 1, false]],
      'la foto guarda cada costo como un tramo, en el orden en que llegaron');
    assert.deepEqual(costos.tramosDelSniper(d2), [{ costo: 10, unidades: 1, medio: false }, { costo: 20, unidades: 1, medio: false }], 'una linea por tramo, cada una con su costo exacto');
    await negC.entradaAuditoria({ sprite_id: deco2.sprite_id, tipo: deco2.tipo, cantidad: 1, precio: 20, keko: 'KekoC' });
    audC = await negC.auditoria('KekoC');
    assert.deepEqual([filaC(sD2).categoria, filaC(sD2).costos_app], ['sobrante', [{ costo_unidad: 20, unidades: 1 }]]);
    assert.deepEqual(costos.tramosDelSniper(filaC(sD2)), [{ costo: 10, unidades: 1, medio: false }],
      'registrado el tramo de 20 (el segundo), queda el de 10: cada lote de la app descuenta el tramo de su mismo costo');
    const d2Id = filaC(sD2).furni_id;
    await negC.crearCompra({ furni_id: d2Id, cantidad: 1, precio_compra: 10 });
    audC = await negC.auditoria('KekoC');
    assert.deepEqual([filaC(sD2).sin_asignar, filaC(sD2).costos_sin_keko, costos.porRegistrar(filaC(sD2)), costos.tramosDelSniper(filaC(sD2))],
      [1, [{ costo_unidad: 10, unidades: 1 }], 0, []], 'lo que explican las unidades sin keko no se propone: eso es «Son de este keko»');
    await negC.moverAKeko({ furni_id: d2Id, cantidad: 1, desde: null, hacia: 'KekoC' });
    audC = await negC.auditoria('KekoC');
    assert.equal(filaC(sD2), undefined, 'asignada, el furni cuadra');
    const mezcla = { diferencia: 4, app: 2, sin_asignar: 0, costos_app: [{ costo_unidad: 90, unidades: 2 }],
      costos: [{ costo_unidad: 100, unidades: 2, costo_medio: false }, { costo_unidad: 150, unidades: 3, costo_medio: false }] };
    assert.deepEqual(costos.tramosDelSniper(mezcla), [{ costo: 150, unidades: 3, medio: false }],
      'lo de la app a otro costo se descuenta del tramo mas antiguo; la unidad que sobra sin tramo va sin costo');
    assert.ok(costos.mismoCosto(3.333333, 3.33) && !costos.mismoCosto(3.33, 3.34), 'los costos se comparan al centimo');
    ok('costos por tramo: el Sniper manda un elemento por cada precio de compra, la bandeja muestra una linea por tramo y cada entrada usa su costo exacto');

    // ── Contrato del Sniper: lote fundido (costo_medio) y todos los LTD en el primer objeto ──
    const ltdF = furnidata.porClase('spyro');
    const sL = { sprite_id: ltdF.sprite_id, tipo: ltdF.tipo };
    r = await enviarInv([
      { ...sL, cantidad: 1, costo_unidad: 1033.3333, unidades_con_costo: 1, costo_medio: true, ltds: [11, '#12', 13] },
      { ...sL, cantidad: 1, costo_unidad: 1100, unidades_con_costo: 1, costo_medio: false },
      { ...sL, cantidad: 1, costo_unidad: 1250, unidades_con_costo: 1, costo_medio: false },
    ]);
    assert.equal(r.error, null);
    audC = await negC.auditoria('KekoC');
    const fL = filaC(sL);
    assert.deepEqual([fL.categoria, fL.habbo, fL.ltds_nuevos], ['no_registrado', 3, [11, 12, 13]], 'los numeros LTD que llegan juntos en el primer objeto valen para todo el furni');
    assert.deepEqual(fL.costos.map((t) => [t.costo_unidad, t.unidades, t.costo_medio]), [[1033.3333, 1, true], [1100, 1, false], [1250, 1, false]]);
    assert.deepEqual(costos.tramosDelSniper(fL).map((t) => [t.unidades, t.medio]), [[1, true], [1, false], [1, false]], 'el aviso de promedio sale solo en el tramo fundido');
    await negC.entradaAuditoria({ sprite_id: sL.sprite_id, tipo: sL.tipo, cantidad: 1, precio: 1033.33, numero_ltd: 12, keko: 'KekoC' });
    audC = await negC.auditoria('KekoC');
    assert.deepEqual([filaC(sL).categoria, filaC(sL).ltds_nuevos, costos.tramosDelSniper(filaC(sL)).map((t) => [t.costo, t.medio])],
      ['sobrante', [11, 13], [[1100, false], [1250, false]]], 'registrado el fundido (con el costo al centimo), quedan los otros dos tramos y los otros dos numeros');
    ok('contrato del Sniper: el lote fundido lleva el aviso de promedio solo en su linea y los LTD que llegan juntos en el primer objeto se eligen en cada tramo');

    // ── «Vinieron de otro keko» solo con evidencia (migracion 20261013000000) ──
    // Caso real: 10 unidades en un keko MANUAL (zBodega) hacian salir «Volvieron de zBodega (10 alla)»
    // en el sobrante de un keko de Sniper, sin ninguna prueba de que se movieran.
    const evid = await crearClienteLocal();
    await evid.crearUsuario('eli@prueba.local', 'clave-eli');
    await evid.auth.signInWithPassword({ email: 'eli@prueba.local', password: 'clave-eli' });
    const conexEv = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: evid });
    await conexEv.iniciar();
    const negEv = crearServicioNegocio({ conexion: conexEv, furnidata });
    const hcB = await negEv.crearCompra({ nombre: 'Cara con Cicatrices', cantidad: 2, precio_compra: 30, keko: 'KekoB' });
    await negEv.crearCompra({ furni_id: hcB.furni_id, cantidad: 10, precio_compra: 30, keko: 'zBodega' });
    const fEv = await negEv.furniPorId(hcB.furni_id);
    const tkA = await negEv.crearToken('VPS A');
    const tkB = await negEv.crearToken('VPS B');
    const fotoEv = (tk, keko, cantidad) => evid.comoAnon().rpc('auditar_inventario', { token_sniper: tk.token, keko, hotel: 'es',
      inventario: cantidad ? [{ sprite_id: fEv.sprite_id, tipo: fEv.tipo, cantidad }] : [] });
    assert.equal((await fotoEv(tkB, 'KekoB', 0)).error, null);
    assert.equal((await fotoEv(tkA, 'KekoA', 2)).error, null);
    let otrosEv = (await negEv.auditoria('KekoA')).filas[0].otros;
    assert.deepEqual(otrosEv, [{ keko: 'KekoB', unidades: 2, auditado: true, faltan: 2 }, { keko: 'zBodega', unidades: 10, auditado: false, faltan: 0 }],
      'KekoB tiene Sniper y en su foto faltan 2: evidencia; zBodega es manual: sin evidencia, aunque tenga 10 en la app');
    assert.equal((await fotoEv(tkB, 'KekoB', 2)).error, null);
    otrosEv = (await negEv.auditoria('KekoA')).filas[0].otros;
    assert.deepEqual(otrosEv.map((o) => [o.keko, o.faltan]), [['KekoB', 0], ['zBodega', 0]], 'si la foto de KekoB tiene sus 2, ya no hay evidencia de que se movieran');
    await evid.cerrar();
    ok('auditoria: «vinieron de otro keko» solo se sugiere con evidencia (sobra aqui y falta en la foto de ese keko); un keko manual nunca, se elige a mano');

    // ── Inventario y Mercadillo por keko (migracion 20261014000000) ──
    const pk = await crearClienteLocal();
    await pk.crearUsuario('pk@prueba.local', 'clave-pk');
    await pk.auth.signInWithPassword({ email: 'pk@prueba.local', password: 'clave-pk' });
    const conexPk = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: pk });
    await conexPk.iniciar();
    const negPk = crearServicioNegocio({ conexion: conexPk, furnidata });
    await negPk.crearKeko('zBodega');
    await negPk.crearKeko('KekoB');
    const kA = await negPk.crearCompra({ nombre: 'Trono HC', cantidad: 5, precio_compra: 100, keko: 'zBodega', fecha_compra: '2026-09-01' });
    const kB = await negPk.crearCompra({ furni_id: kA.furni_id, cantidad: 5, precio_compra: 90, keko: 'KekoB', fecha_compra: '2026-09-10' });
    const kS = await negPk.crearCompra({ furni_id: kA.furni_id, cantidad: 2, precio_compra: 80, fecha_compra: '2026-08-01' });
    const lotePk = async (id) => (await pk.from('compras').select('id,estado,cantidad,keko,origen_id').eq('id', id)).data[0];
    const lotesPk = async (estado) => (await pk.from('compras').select('id,estado,cantidad,keko,origen_id').eq('estado', estado).order('id')).data;
    // «Publicar» desde el bloque de KekoB: FIFO solo entre sus lotes (los de zBodega y lo sin keko son mas antiguos).
    let rPk = await negPk.publicarFurni(kA.furni_id, { cantidad: 3, precio_lista: 150, keko: 'kekob' });
    assert.deepEqual([rPk.cantidad, rPk.en_mano, (await lotePk(kB.id)).cantidad, (await lotePk(kA.id)).cantidad, (await lotePk(kS.id)).cantidad], [3, 2, 2, 5, 2],
      'publicar desde un keko solo toma sus lotes (sin distinguir mayusculas)');
    const pubB = (await lotesPk('publicado'))[0];
    assert.deepEqual([pubB.cantidad, pubB.keko, pubB.origen_id], [3, 'KekoB', kB.id], 'la parte publicada conserva el keko de su lote');
    await rechaza(negPk.venderFurni(kA.furni_id, { cantidad: 1, keko: 'zBodega' }), /en el keko zBodega/);
    rPk = await negPk.venderFurni(kA.furni_id, { cantidad: 1, keko: 'KekoB' });
    const vendB = await lotePk(rPk.ventas[0].venta_id);
    assert.deepEqual([vendB.estado, vendB.keko], ['vendido', 'KekoB'], 'lo vendido de una parte conserva el keko');
    await negPk.publicarFurni(kA.furni_id, { cantidad: 1, precio_lista: 150, sin_keko: true });
    const pubS = (await lotesPk('publicado')).find((l) => l.origen_id === kS.id);
    assert.deepEqual([pubS.cantidad, pubS.keko, (await lotePk(kS.id)).cantidad], [1, null, 1], '«sin keko» solo toma los lotes sin keko');
    await rechaza(negPk.retirarFurni(kA.furni_id, { cantidad: 1, keko: 'zBodega' }), /en el keko zBodega/);
    await negPk.retirarFurni(kA.furni_id, { cantidad: 1, keko: 'KekoB' });
    assert.deepEqual([(await lotePk(kB.id)).cantidad, (await lotePk(pubB.id)).cantidad], [3, 1], 'retirar desde KekoB vuelve a su lote de KekoB');
    const ambos = await pk.rpc('publicar_furni', { p_furni_id: kA.furni_id, p_cantidad: 1, p_precio_lista: 1, p_keko: 'zBodega', p_sin_keko: true });
    assert.match(ambos.error.message, /no los dos/);
    // Separar un LTD de un lote de varias unidades: la unidad nueva sigue en su keko.
    const ltdPk = await negPk.asignarLtd(kA.id, 12);
    assert.deepEqual([ltdPk.separado, ltdPk.lote.keko], [true, 'zBodega'], 'la unidad LTD separada conserva el keko');
    // Al volver a Comprado, solo se fusiona con su lote de origen si sigue en el mismo keko.
    await pk.pg.query('update public.compras set keko = $1 where id = $2', ['KekoB', kA.id]);
    const pubA = (await negPk.publicarFurni(kA.furni_id, { cantidad: 1, precio_lista: 150, keko: 'KekoB' })).lotes[0];
    await pk.pg.query('update public.compras set keko = $1 where id = $2', ['zBodega', pubA.origen_id]);
    const retA = await negPk.retirarLote(pubA.lote_id);
    assert.equal(retA.fusionada, false, 'no se fusiona con un lote que ya esta en otro keko');
    assert.equal((await lotePk(pubA.lote_id)).keko, 'KekoB');
    // El orden de los bloques: listar_kekos trae `desde`.
    const tkPk = await negPk.crearToken('VPS Norte');
    assert.equal((await pk.comoAnon().rpc('auditar_inventario', { token_sniper: tkPk.token, keko: 'SniperNorte', hotel: 'es', inventario: [] })).error, null);
    const listaPk = (await negPk.listarKekos()).kekos;
    assert.ok(listaPk.every((k) => k.desde), 'cada keko trae desde cuando existe');
    const kekosJs = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'kekos.js')).href);
    assert.deepEqual(kekosJs.ordenarKekos(listaPk).map((k) => k.nombre), ['zBodega', 'KekoB', 'SniperNorte'], 'manuales por antiguedad y luego los de Sniper');
    await pk.cerrar();

    // Sin la migracion 18: si el furni solo esta en ese keko, se hace igual; si hay lotes de otro, 428.
    const pk17 = await crearClienteLocal({ omitir: ['20261014000000_inventario_por_keko.sql', '20261015000000_ventas_sniper.sql', '20261016000000_hora_ventas_manuales.sql', '20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await pk17.crearUsuario('pk17@prueba.local', 'clave-pk17');
    await pk17.auth.signInWithPassword({ email: 'pk17@prueba.local', password: 'clave-pk17' });
    const conex17 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: pk17 });
    await conex17.iniciar();
    const neg17 = crearServicioNegocio({ conexion: conex17, furnidata });
    const s17 = await neg17.crearCompra({ nombre: 'Trono HC', cantidad: 4, precio_compra: 100, keko: 'zBodega' });
    assert.equal((await neg17.publicarFurni(s17.furni_id, { cantidad: 2, precio_lista: 150, keko: 'zBodega' })).cantidad, 2, 'sin la migracion, un furni que solo esta en ese keko se publica igual');
    const perdio = (await pk17.from('compras').select('id,keko,origen_id').eq('estado', 'publicado')).data[0];
    assert.equal(perdio.keko, null, 'antes de la migracion, la parte publicada perdia el keko');
    await neg17.crearCompra({ furni_id: s17.furni_id, cantidad: 1, precio_compra: 90, keko: 'KekoB' });
    await rechaza(neg17.publicarFurni(s17.furni_id, { cantidad: 1, precio_lista: 150, keko: 'zBodega' }), /20261014000000_inventario_por_keko/);
    // Una fila en mano sin keko que salio de un lote: la migracion no la toca (se asigna en la Auditoria).
    await pk17.pg.query("insert into public.compras (propietario, furni_id, estado, cantidad, moneda_compra, precio_compra, origen_id, fuente) select propietario, furni_id, 'comprado', 1, moneda_compra, precio_compra, id, fuente from public.compras where id = $1", [s17.id]);
    await pk17.pg.exec(fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261014000000_inventario_por_keko.sql'), 'utf8'));
    const tras = (await pk17.from('compras').select('id,estado,keko').order('id')).data;
    assert.equal(tras.find((l) => l.id === perdio.id).keko, 'zBodega', 'la migracion devuelve el keko a lo publicado que lo perdio');
    assert.equal(tras.filter((l) => l.estado === 'comprado' && l.keko === null).length, 1, 'lo en mano sin keko se sigue asignando en la Auditoria');
    await pk17.cerrar();

    // Los bloques: un keko de los lotes que la lista no conoce va con los manuales; «sin keko» al final.
    const agr = kekosJs.agruparPorKeko(
      [{ id: 1, keko: 'kekob' }, { id: 2, keko: null }, { id: 3, keko: 'Bodega' }, { id: 4, keko: 'SniperNorte' }, { id: 5, keko: 'ZBODEGA' }],
      [{ nombre: 'SniperNorte', origen: 'sniper', desde: '2026-08-30T10:00:00Z' }, { nombre: 'KekoB', origen: 'manual', id: 2, desde: '2026-09-12T10:00:00Z' },
       { nombre: 'zBodega', origen: 'manual', id: 1, desde: '2026-09-02T10:00:00Z' }, { nombre: 'Vacio', origen: 'manual', id: 3, desde: '2026-09-20T10:00:00Z' }],
      (x) => x.keko);
    assert.deepEqual(agr.bloques.map((b) => [b.keko.nombre, b.keko.origen, b.items.map((x) => x.id)]),
      [['zBodega', 'manual', [5]], ['KekoB', 'manual', [1]], ['Bodega', 'manual', [3]], ['SniperNorte', 'sniper', [4]], [null, 'sin', [2]]]);
    assert.deepEqual(agr.vacios, ['Vacio']);
    assert.deepEqual([kekosJs.ambitoDe(agr.bloques[0].keko), kekosJs.ambitoDe(agr.bloques[4].keko)], [{ keko: 'zBodega' }, { sin_keko: true }]);
    ok('inventario por keko: publicar, vender y retirar desde un bloque solo tocan ese keko (o lo sin keko); las partes de un lote conservan su keko; la migracion devuelve el keko a lo publicado y vendido; bloques en el orden del dueno');

    // ── Inventario agrupado (v1.8.0): «1º en salir» es el lote que la base toma de verdad ──
    const gr = await crearClienteLocal();
    await gr.crearUsuario('gr@prueba.local', 'clave-gr');
    await gr.auth.signInWithPassword({ email: 'gr@prueba.local', password: 'clave-gr' });
    const conexGr = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: gr });
    await conexGr.iniciar();
    const negGr = crearServicioNegocio({ conexion: conexGr, furnidata });
    await negGr.crearKeko('zBodega');
    const grA = await negGr.crearCompra({ nombre: 'Cara con Cicatrices', cantidad: 2, precio_compra: 24, keko: 'zBodega', fecha_compra: '2026-09-20' });
    const grF = grA.furni_id;
    const grB = await negGr.crearCompra({ furni_id: grF, cantidad: 1, precio_compra: 22, keko: 'zBodega', fecha_compra: '2026-09-05' });
    const grC = await negGr.crearCompra({ furni_id: grF, cantidad: 3, precio_compra: 21, keko: 'zBodega', fecha_compra: '2026-09-05' });
    const grD = await negGr.crearCompra({ furni_id: grF, cantidad: 1, precio_compra: 30, keko: 'zBodega', fecha_compra: '2026-09-25' });
    assert.equal((await gr.from('compras').update({ fecha_compra: null }).eq('id', grD.id)).error, null);
    const grP = await negGr.crearCompra({ furni_id: grF, cantidad: 2, precio_compra: 26, keko: 'zBodega', fecha_compra: '2026-08-01' });
    assert.equal((await gr.from('compras').update({ pendiente: true }).eq('id', grP.id)).error, null);
    await negGr.crearCompra({ furni_id: grF, cantidad: 4, precio_compra: 20, fecha_compra: '2026-07-01' });   // sin keko: es otro bloque
    const bloqueGr = async (estado) => (await negGr.listarCompras()).filter((l) => l.furni_id === grF && l.estado === estado && l.keko === 'zBodega');
    const tomadosGr = [];
    for (let i = 0; i < 7; i++) {
      const grupo = gruposJs.agruparPorFurni(await bloqueGr('comprado'), 'comprado')[0];
      const r = await negGr.publicarFurni(grF, { cantidad: 1, precio_lista: 150, keko: 'zBodega' });
      const tomado = r.lotes[0].dividido ? r.lotes[0].origen_id : r.lotes[0].lote_id;
      assert.equal(tomado, grupo.primero, `publicacion ${i + 1}: la base toma el lote marcado «1º en salir»`);
      tomadosGr.push(tomado);
    }
    assert.deepEqual(tomadosGr, [grD.id, grB.id, grC.id, grC.id, grC.id, grA.id, grA.id], 'sin fecha primero, mismo dia por id; nunca lo por revisar ni lo de otro bloque');
    assert.deepEqual((await bloqueGr('comprado')).map((l) => [l.id, l.pendiente]), [[grP.id, true]], 'en mano solo queda lo por revisar');
    // Publicado: el orden de vender_furni (publicado_en asc nulls first, id asc).
    const pubGr = await bloqueGr('publicado');
    assert.equal(pubGr.length, 7);
    assert.equal((await gr.from('compras').update({ publicado_en: null }).eq('id', pubGr[4].id)).error, null);
    for (let i = 0; i < 3; i++) {
      const grupo = gruposJs.agruparPorFurni(await bloqueGr('publicado'), 'publicado')[0];
      const r = await negGr.venderFurni(grF, { cantidad: 1, keko: 'zBodega' });
      assert.equal(r.ventas[0].lote_id, grupo.lotes[0].id, `venta ${i + 1}: la base vende el primero del grupo publicado`);
      if (i === 0) assert.equal(r.ventas[0].lote_id, pubGr[4].id, 'lo publicado sin fecha sale primero');
    }
    const bloquePubGr = await bloqueGr('publicado');
    assert.equal(gruposJs.composicionLotes(bloquePubGr, 'publicado').total, comision.resumenPublicado(bloquePubGr).neto,
      'con lotes reales de la base, la dona del Inventario y el Mercadillo dan el mismo neto');
    const gVenGr = gruposJs.agruparPorFurni(await bloqueGr('vendido'), 'vendido')[0];
    assert.deepEqual([gVenGr.unidades, gVenGr.lotes.length], [3, 3], 'las 3 ventas quedan en un solo grupo de Vendido');
    // «Publicar» de UN lote dentro de su furni (fase 4): publicar_lote toca solo ese lote.
    const plA = await negGr.crearCompra({ nombre: 'Pato HC', cantidad: 4, precio_compra: 90, keko: 'zBodega', fecha_compra: '2026-09-01' });
    const plB = await negGr.crearCompra({ furni_id: plA.furni_id, cantidad: 5, precio_compra: 95, keko: 'zBodega', fecha_compra: '2026-09-10' });
    const plC = await negGr.crearCompra({ furni_id: plA.furni_id, cantidad: 2, precio_compra: 99, keko: 'zBodega', fecha_compra: '2026-09-20' });
    const parte = await negGr.publicarLote(plB.id, { cantidad: 2, precio_lista: 140 });
    assert.deepEqual([parte.dividida, parte.publicado.cantidad, parte.publicado.estado, parte.publicado.keko, parte.publicado.origen_id, parte.original.cantidad, parte.original.estado],
      [true, 2, 'publicado', 'zBodega', plB.id, 3, 'comprado'], 'una parte del lote: se divide, la parte publicada conserva su keko y el resto sigue en Comprado');
    const entero = await negGr.publicarLote(plC.id, { precio_lista: 150 });
    assert.deepEqual([entero.dividida, entero.publicado.id, entero.publicado.cantidad, entero.publicado.estado], [false, plC.id, 2, 'publicado'], 'el lote entero: pasa a Publicado sin dividirse');
    const intacto = (await negGr.listarCompras()).find((l) => l.id === plA.id);
    assert.deepEqual([intacto.estado, intacto.cantidad], ['comprado', 4], 'el lote mas antiguo del furni no se toca (no es FIFO: es ese lote)');
    await gr.cerrar();
    ok('inventario agrupado contra la base: en cada publicacion, publicar_furni toma el lote marcado «1º en salir» (sin fecha primero, mismo dia por id, nunca lo por revisar ni otro keko) y vender_furni vende el primero del grupo publicado; «Publicar» de un lote toca solo ese lote (dividido si es una parte, con su keko)');

    // ── Ventas del Sniper (migracion 20261015000000) ──
    const vs = await crearClienteLocal();
    await vs.crearUsuario('vs@prueba.local', 'clave-vs');
    await vs.auth.signInWithPassword({ email: 'vs@prueba.local', password: 'clave-vs' });
    const conexVs = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: vs });
    await conexVs.iniciar();
    const negVs = crearServicioNegocio({ conexion: conexVs, furnidata });
    const anonVs = vs.comoAnon();
    const tkVs = await negVs.crearToken('VPS Ventas');
    assert.equal((await anonVs.rpc('auditar_inventario', { token_sniper: tkVs.token, keko: 'Sol_Demo', hotel: 'es', inventario: [] })).error, null);
    const evVs = async (eventos, token = tkVs.token) => (await anonVs.rpc('registrar_eventos_sniper', { token_sniper: token, eventos })).data;
    const sqlVs = async (q, p = []) => (await vs.pg.query(q, p)).rows;
    const loteVs = async (id) => (await vs.from('compras').select('id,estado,cantidad,keko,numero_ltd,precio_venta,comision_venta,vendido_por,vendido_en,fecha_venta,publicado_en,origen_id').eq('id', id)).data[0];
    const porAsignar = async (idExt) => (await vs.from('ventas_por_asignar').select('*').eq('id_externo', idExt)).data[0];
    const H = 3600000;
    const T0 = Date.now() - 5 * H;
    const compraVs = (id, sprite, cantidad, precio, extra = {}) => ({ tipo_evento: 'compra', id_externo: id, sprite_id: sprite, cantidad, precio, hotel: 'es', ...extra });
    const publicarVs = (id, sprite, cantidad, lista, fecha, extra = {}) => ({ tipo_evento: 'publicar', id_externo: id, sprite_id: sprite, cantidad, precio_lista: lista, hotel: 'es', fecha, ...extra });
    const ventaVs = (id, sprite, precio, fecha, extra = {}) => ({ tipo_evento: 'venta', id_externo: id, oferta_id: null, hotel: 'es', keko: 'Sol_Demo', sprite_id: sprite, tipo: 'suelo', precio, numero_ltd: null, fecha, ...extra });

    // Una venta: 7 a 128 (costo 115) -> 6 publicadas + 1 vendida con 125 netos y 3 de comision.
    const S1 = 990001;
    let rVs = await evVs([compraVs('vs_c1', S1, 7, 115), publicarVs('vs_p1', S1, 7, 128, T0)]);
    assert.equal(rVs.procesados, 2);
    const pub1 = rVs.eventos[1].lotes[0].lote_id;
    assert.equal(new Date((await loteVs(pub1)).publicado_en).getTime(), T0, 'publicar guarda la hora de Habbo (fecha en ms) como hora de publicacion');
    rVs = await evVs([ventaVs('ven_1001', S1, 128, T0 + H)]);
    let eVs = rVs.eventos[0];
    assert.deepEqual([rVs.procesados, rVs.por_asignar, eVs.por_asignar, eVs.lote_id, eVs.dividida, eVs.precio, eVs.comision, eVs.neto, eVs.mismo_precio, eVs.ganancia_cr, eVs.keko],
      [1, 0, false, pub1, true, 128, 3, 125, true, 10, 'Sol_Demo']);
    const vend1 = await loteVs(eVs.lote_vendido_id);
    assert.deepEqual([vend1.estado, vend1.cantidad, vend1.precio_venta, vend1.comision_venta, vend1.vendido_por, vend1.keko, vend1.origen_id],
      ['vendido', 1, 125, 3, 'sniper', 'Sol_Demo', pub1]);
    assert.equal(vend1.fecha_venta, new Date(T0 + H).toISOString().slice(0, 10), 'el dia de la venta (UTC)');
    assert.equal(new Date(vend1.vendido_en).getTime(), T0 + H, 'y la hora exacta de la venta');
    assert.equal((await loteVs(pub1)).cantidad, 6);
    assert.equal((await negVs.compraPorId(vend1.id)).vendido_por, 'sniper', 'v_compras expone vendido_por');
    rVs = await evVs([ventaVs('ven_1001', S1, 128, T0 + H)]);
    assert.deepEqual([rVs.duplicados, rVs.procesados, (await loteVs(pub1)).cantidad], [1, 0, 6], 'la misma venta (mismo id) no se cuenta dos veces');
    // Otro keko nunca, aunque sea mas antiguo y del mismo precio; el keko sin distinguir mayusculas; otro precio -> el real.
    const loteBodega = (await sqlVs("insert into public.compras (propietario, furni_id, estado, cantidad, moneda_compra, precio_compra, precio_lista, moneda_lista, publicado_en, publicado_por, keko, sprite_id) select propietario, furni_id, 'publicado', 2, 'creditos', 90, 128, 'creditos', $2::timestamptz, 'sniper', 'Bodega', sprite_id from public.compras where id = $1 returning id", [pub1, new Date(T0 - 24 * H).toISOString()]))[0].id;
    rVs = await evVs([ventaVs('ven_1002', S1, 140, T0 + 2 * H, { keko: 'sol_demo' })]);
    eVs = rVs.eventos[0];
    const com140 = comision.calcularComision(140);
    assert.deepEqual([eVs.lote_id, eVs.mismo_precio, eVs.neto, eVs.comision], [pub1, false, 140 - com140, com140], 'un precio distinto al de lista vende al precio real');
    assert.equal((await loteVs(loteBodega)).cantidad, 2, 'un lote de otro keko nunca se toca');
    // La hora: lo publicado despues de la venta no se vende (queda por asignar); dentro de 2 min, si.
    const S2 = 990002;
    const T2 = Date.now() - H;
    await evVs([compraVs('vs_c2', S2, 2, 50), publicarVs('vs_p2', S2, 2, 60, T2)]);
    rVs = await evVs([ventaVs('ven_2001', S2, 60, T2 - 5 * 60000)]);
    assert.deepEqual([rVs.procesados, rVs.por_asignar, rVs.eventos[0].por_asignar, rVs.eventos[0].causa], [1, 1, true, 'despues']);
    assert.match(rVs.eventos[0].motivo, /se publicó después de la venta/);
    rVs = await evVs([ventaVs('ven_2002', S2, 60, T2 - 60000)]);
    assert.equal(rVs.eventos[0].por_asignar, false, 'dentro de los 2 min de margen se vende');
    // Lo sin keko sirve de respaldo (lo publicado sin fecha, como lo del Excel, cuenta) y la unidad vendida toma el keko de la venta.
    const S3 = 990003;
    rVs = await evVs([compraVs('vs_c3', S3, 3, 20), publicarVs('vs_p3', S3, 3, 30, T0)]);
    const pub3 = rVs.eventos[1].lotes[0].lote_id;
    await sqlVs('update public.compras set keko = null, publicado_en = null where id = $1', [pub3]);
    eVs = (await evVs([ventaVs('ven_3001', S3, 30, T0)])).eventos[0];
    assert.deepEqual([eVs.lote_id, eVs.keko, (await loteVs(eVs.lote_vendido_id)).keko, (await loteVs(pub3)).keko], [pub3, 'Sol_Demo', 'Sol_Demo', null]);
    // LTD: el mismo numero primero; si no esta, uno sin numero (queda anotado); uno con OTRO numero nunca.
    const S4 = 990004;
    await evVs([compraVs('vs_c4a', S4, 1, 200, { numero_ltd: 1475 }), compraVs('vs_c4b', S4, 1, 190), publicarVs('vs_p4', S4, 2, 210, T0)]);
    let rL = await evVs([ventaVs('ven_4001', S4, 210, T0 + H, { numero_ltd: 1475 })]);
    assert.deepEqual([(await loteVs(rL.eventos[0].lote_vendido_id)).numero_ltd, rL.eventos[0].neto], [1475, 205], 'el LTD con su numero (210 - 5 = 205)');
    await evVs([compraVs('vs_c4c', S4, 1, 200, { numero_ltd: 1600 }), publicarVs('vs_p4b', S4, 1, 210, T0)]);
    rL = await evVs([ventaVs('ven_4002', S4, 210, T0 + H, { numero_ltd: 1500 })]);
    const vend1500 = rL.eventos[0].lote_vendido_id;
    assert.equal((await loteVs(vend1500)).numero_ltd, 1500, 'sin ese numero publicado, uno sin numero, que queda con el de la venta');
    rL = await evVs([ventaVs('ven_4003', S4, 210, T0 + H, { numero_ltd: 1601 })]);
    assert.deepEqual([rL.eventos[0].por_asignar, rL.eventos[0].causa], [true, 'ltd'], 'un LTD con otro numero nunca se toca');
    // Sin tipo (el bot no sabe si es de suelo o de pared): el unico furni con ese sprite; dos con algo publicado -> por asignar.
    const S5 = 990005;
    await evVs([compraVs('vs_c5', S5, 2, 10), publicarVs('vs_p5', S5, 2, 15, T0)]);
    assert.equal((await evVs([ventaVs('ven_5001', S5, 15, T0 + H, { tipo: null })])).eventos[0].por_asignar, false, 'un solo furni con ese sprite: se vende');
    await evVs([compraVs('vs_c5p', S5, 1, 10, { tipo: 'pared' }), publicarVs('vs_p5p', S5, 1, 15, T0, { tipo: 'pared' })]);
    eVs = (await evVs([ventaVs('ven_5002', S5, 15, T0 + H, { tipo: null })])).eventos[0];
    assert.deepEqual([eVs.por_asignar, eVs.causa], [true, 'espacio']);
    assert.equal((await evVs([ventaVs('ven_5003', S5, 15, T0 + H, { tipo: 'pared' })])).eventos[0].por_asignar, false, 'con tipo, el de ese espacio');
    eVs = (await evVs([ventaVs('ven_9001', 990099, 50, T0 + H)])).eventos[0];
    assert.deepEqual([eVs.por_asignar, eVs.causa, eVs.neto], [true, 'sin_furni', 50 - comision.calcularComision(50)]);
    ok('ventas del Sniper: cada venta pasa UNA unidad de Publicado a Vendido en su keko (128 -> 125 netos + 3; LTD #1475 a 210 -> 205), por numero LTD, keko, precio y antiguedad; nunca otro keko ni lo publicado despues de la venta; la misma venta no se cuenta dos veces');

    // Lo mal formado va a errores y no se registra.
    rVs = await evVs([
      ventaVs('mal_1', S1, 128, Math.floor((T0 + H) / 1000)), ventaVs('mal_2', S1, 128, T0 + H, { keko: '' }),
      ventaVs('mal_3', S1, null, T0 + H), ventaVs('mal_4', S1, 128, null), ventaVs('mal_5', S1, 128, T0 + H, { cantidad: 2 }),
      ventaVs('mal_6', S1, 128, T0 + H, { hotel: 'origins' }), ventaVs('mal_7', S1, 128, T0 + H, { tipo: 'techo' }), ventaVs('mal_8', S1, 12.5, T0 + H),
    ]);
    assert.deepEqual([rVs.procesados, rVs.errores.length], [0, 8]);
    [/segundos en vez de milisegundos/, /Falta keko/, /Falta precio/, /Falta fecha/, /una sola unidad/, /Solo se aceptan eventos de Habbo\.es/, /tipo no valido/, /Falta precio o no es valido/]
      .forEach((patron, i) => assert.match(rVs.errores[i].error, patron));
    assert.equal((await sqlVs("select count(*)::int as n from public.eventos_sniper where id_externo like 'mal_%'"))[0].n, 0, 'lo rechazado no queda registrado');
    assert.equal((await loteVs(pub1)).cantidad, 5);
    // Se reintenta sola: la venta que llego antes que su publicacion (un publicar atrasado) se aplica al llegar este...
    const S6 = 990006;
    await evVs([compraVs('vs_c6', S6, 2, 30)]);
    eVs = (await evVs([ventaVs('ven_6001', S6, 45, T0 + H)])).eventos[0];
    assert.deepEqual([eVs.por_asignar, eVs.causa], [true, 'sin_lote']);
    rVs = await evVs([publicarVs('vs_p6', S6, 2, 45, T0)]);
    assert.equal(rVs.eventos[0].ventas_asignadas, 1, 'el publicar aplica la venta que esperaba');
    const pend6 = await porAsignar('ven_6001');
    assert.deepEqual([pend6.estado, (await loteVs(pend6.lote_vendido_id)).vendido_por], ['aplicada', 'sniper']);
    // ...pero una publicacion POSTERIOR a la venta no se la come.
    await evVs([compraVs('vs_c2b', S2, 1, 50)]);
    assert.equal((await evVs([publicarVs('vs_p2b', S2, 1, 60, Date.now())])).eventos[0].ventas_asignadas, 0, 'una publicacion posterior a la venta no se la come');
    // La bandeja: con las reglas (aun no casa) no; a un lote elegido (sin la regla de la hora) si; despues, ya resuelta.
    const pend2 = await porAsignar('ven_2001');
    let rB = await vs.rpc('aplicar_venta_por_asignar', { p_id: pend2.id });
    assert.match(rB.error.message, /se publicó después de la venta\. Elige el lote a mano/);
    const loteS2 = (await sqlVs("select id from public.compras where furni_id = $1 and estado = 'publicado' order by id limit 1", [pend2.furni_id]))[0].id;
    rB = await vs.rpc('aplicar_venta_por_asignar', { p_id: pend2.id, p_lote_id: loteS2 });
    assert.equal(rB.error, null);
    assert.deepEqual([rB.data.neto, (await loteVs(rB.data.lote_vendido_id)).vendido_por, (await porAsignar('ven_2001')).estado],
      [60 - comision.calcularComision(60), 'sniper', 'aplicada']);
    assert.match((await vs.rpc('aplicar_venta_por_asignar', { p_id: pend2.id })).error.message, /ya se resolvió/);
    const pend9 = await porAsignar('ven_9001');
    assert.match((await vs.rpc('aplicar_venta_por_asignar', { p_id: pend9.id, p_lote_id: pub1 })).error.message, /otro furni/);
    const pendL = await porAsignar('ven_4003');
    const lote1600 = (await sqlVs('select id from public.compras where numero_ltd = 1600'))[0].id;
    assert.match((await vs.rpc('aplicar_venta_por_asignar', { p_id: pendL.id, p_lote_id: lote1600 })).error.message, /LTD #1600 y la venta fue del #1601/);
    eVs = (await evVs([ventaVs('ven_1003', S1, 128, T0 - H)])).eventos[0];
    assert.equal(eVs.causa, 'despues');
    const pend1 = await porAsignar('ven_1003');
    assert.match((await vs.rpc('aplicar_venta_por_asignar', { p_id: pend1.id, p_lote_id: loteBodega })).error.message, /está en Bodega y la venta fue en Sol_Demo/);
    rB = await vs.rpc('descartar_venta_por_asignar', { p_id: pend1.id });
    assert.deepEqual([rB.error, rB.data.estado, (await porAsignar('ven_1003')).estado], [null, 'descartada', 'descartada']);
    assert.match((await vs.rpc('aplicar_venta_por_asignar', { p_id: pend1.id })).error.message, /ya se resolvió/);
    assert.equal((await loteVs(pub1)).cantidad, 5, 'descartar no toca ningun lote');
    // Seguridad: la clave anon no ve la bandeja ni llega a las funciones; otro usuario tampoco ve ni toca las ventas ajenas.
    const anonLee = await anonVs.from('ventas_por_asignar').select('id');
    assert.ok(anonLee.error || anonLee.data.length === 0, 'anon no lee la bandeja');
    assert.ok((await anonVs.rpc('aplicar_venta_por_asignar', { p_id: pend9.id })).error, 'anon no aplica');
    assert.ok((await anonVs.rpc('descartar_venta_por_asignar', { p_id: pend9.id })).error, 'anon no descarta');
    assert.ok((await anonVs.rpc('_reintentar_ventas', { p_propietario: pend9.propietario, p_furni: pend2.furni_id })).error, 'anon no llega a las funciones internas');
    await vs.crearUsuario('vs2@prueba.local', 'clave-vs2');
    const vs2 = vs.comoAnon();
    await vs2.auth.signInWithPassword({ email: 'vs2@prueba.local', password: 'clave-vs2' });
    assert.equal((await vs2.from('ventas_por_asignar').select('id')).data.length, 0, 'cada usuario ve solo sus ventas por asignar');
    assert.match((await vs2.rpc('aplicar_venta_por_asignar', { p_id: pend9.id })).error.message, /no existe/);
    assert.match((await vs2.rpc('descartar_venta_por_asignar', { p_id: pend9.id })).error.message, /no existe/);
    assert.equal((await porAsignar('ven_9001')).estado, 'pendiente');
    // Desde el servidor local: la bandeja, aplicar a un lote elegido, descartar y el detalle de lo que llego.
    let bandejaVs = await negVs.ventasPorAsignar();
    assert.deepEqual([bandejaVs.disponible, bandejaVs.ventas.map((v) => v.causa).sort()], [true, ['espacio', 'ltd', 'sin_furni']]);
    await rechaza(negVs.aplicarVentaPorAsignar(pendL.id, { lote_id: 'abc' }), /El lote/);
    await rechaza(negVs.aplicarVentaPorAsignar(pendL.id, { lote_id: lote1600 }), /LTD #1600/);
    const pend5 = await porAsignar('ven_5002');
    const loteS5 = (await sqlVs("select c.id from public.compras c join public.furnis f on f.id = c.furni_id where f.sprite_id = $1 and f.tipo = 'suelo' and c.estado = 'publicado'", [S5]))[0].id;
    const aplicadaVs = await negVs.aplicarVentaPorAsignar(pend5.id, { lote_id: loteS5 });
    assert.deepEqual([aplicadaVs.lote_id, aplicadaVs.precio, (await porAsignar('ven_5002')).estado, new Date((await loteVs(aplicadaVs.lote_vendido_id)).vendido_en).getTime()],
      [loteS5, 15, 'aplicada', T0 + H], 'el espacio dudoso se resuelve eligiendo el lote; la venta guarda su hora');
    assert.deepEqual(await negVs.descartarVentaPorAsignar(pend9.id), { id: pend9.id, estado: 'descartada' });
    bandejaVs = await negVs.ventasPorAsignar();
    assert.deepEqual(bandejaVs.ventas.map((v) => [v.id, v.keko, v.numero_ltd, v.precio]), [[pendL.id, 'Sol_Demo', 1601, 210]]);
    const idsVs = (await sqlVs("select id from public.eventos_sniper where id_externo in ('ven_1001', 'ven_9001') order by id")).map((x) => x.id);
    const detVs = (await negVs.detalleVentas(idsVs.concat([999999]))).sort((a, b) => a.id - b.id);
    assert.deepEqual(detVs.map((d) => [d.keko, d.nombre, d.sprite_id, d.precio, d.ganancia_cr, d.por_asignar]),
      [['Sol_Demo', 'Sprite 990001 (suelo)', S1, 128, 10, false], ['Sol_Demo', null, 990099, 50, null, true]], 'el detalle de lo que llego, para el aviso del sistema');
    ok('ventas por asignar: lo que no casa (furni sin registrar, espacio dudoso, LTD con otro numero, publicado despues) se guarda y se aplica solo al llegar su publicacion (nunca una posterior); la bandeja lo aplica a un lote elegido o lo descarta; lo mal formado va a errores sin registrarse; nadie mas la ve');

    // publicar: fecha ISO; en el futuro, ilegible o sin ella -> la hora de llegada.
    const S7 = 990007;
    await evVs([compraVs('vs_c7', S7, 4, 5)]);
    const antesVs = Date.now();
    rVs = await evVs([publicarVs('vs_p7a', S7, 1, 9, new Date(T0).toISOString()), publicarVs('vs_p7b', S7, 1, 9, Date.now() + 24 * H),
                      publicarVs('vs_p7c', S7, 1, 9, 'mañana'), publicarVs('vs_p7d', S7, 1, 9, undefined)]);
    const horasVs = rVs.eventos.map((x) => new Date(x.publicado_en).getTime());
    assert.equal(horasVs[0], T0, 'fecha en texto ISO');
    assert.ok(horasVs.slice(1).every((x) => x >= antesVs - 5000 && x <= Date.now() + 5000), 'en el futuro, ilegible o sin fecha: la hora de llegada');
    // recuperar ya no cruza kekos: no toma el lote de Bodega (aunque sea del Sniper y mas antiguo).
    rVs = await evVs([{ tipo_evento: 'recuperar', id_externo: 'vs_r1', sprite_id: S1, cantidad: 1, hotel: 'es' }]);
    assert.equal(rVs.eventos[0].lotes[0].desde_lote, pub1);
    rVs = await evVs([{ tipo_evento: 'recuperar', id_externo: 'vs_r2', sprite_id: S1, cantidad: 10, hotel: 'es' }]);
    assert.deepEqual([rVs.eventos[0].cantidad, rVs.eventos[0].faltante], [4, 6]);
    rVs = await evVs([{ tipo_evento: 'recuperar', id_externo: 'vs_r3', sprite_id: S1, cantidad: 1, hotel: 'es' }]);
    assert.match(rVs.errores[0].error, /en el keko Sol_Demo ni sin keko/);
    assert.equal((await loteVs(loteBodega)).cantidad, 2, 'lo de otro keko nunca');
    // El Resumen cuenta las ventas del Sniper como ganancia real; revertir una la deshace y limpia vendido_por.
    assert.equal((await negVs.listarFurnis()).find((f) => f.sprite_id === S1).ganancia_realizada_cr, (125 - 115) + (140 - com140 - 115));
    const revVs = await negVs.revertirVenta(vend1500);
    const tras1500 = await loteVs(vend1500);
    assert.deepEqual([revVs.fusionada, tras1500.estado, tras1500.vendido_por, tras1500.vendido_en, tras1500.numero_ltd], [false, 'publicado', null, null, 1500],
      'revertir limpia vendido_por y la hora (el LTD numerado no se fusiona)');
    // La limpieza profunda de un token borra tambien las ventas por asignar de su keko.
    const tkKekoViejo = await negVs.crearToken('VPS Viejo');
    assert.equal((await anonVs.rpc('auditar_inventario', { token_sniper: tkKekoViejo.token, keko: 'KekoViejo', hotel: 'es', inventario: [] })).error, null);
    assert.equal((await evVs([ventaVs('ven_7001', 990098, 10, T0 + H, { keko: 'KekoViejo' })], tkKekoViejo.token)).por_asignar, 1);
    await negVs.revocarToken(tkKekoViejo.id);
    await negVs.borrarToken(tkKekoViejo.id, { limpieza: true });
    assert.equal((await vs.from('ventas_por_asignar').select('id').eq('keko', 'KekoViejo')).data.length, 0);
    assert.ok((await vs.from('ventas_por_asignar').select('id').eq('keko', 'Sol_Demo')).data.length > 0, 'las de otros kekos se quedan');
    await vs.cerrar();
    // Sobre una base con la 18: la venta se rechaza (sin registrarse); con la migracion (dos veces) ya entra.
    const v18 = await crearClienteLocal({ omitir: ['20261015000000_ventas_sniper.sql', '20261016000000_hora_ventas_manuales.sql', '20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await v18.crearUsuario('v18@prueba.local', 'clave-v18');
    await v18.auth.signInWithPassword({ email: 'v18@prueba.local', password: 'clave-v18' });
    const conex18 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: v18 });
    await conex18.iniciar();
    const neg18 = crearServicioNegocio({ conexion: conex18, furnidata });
    const tk18 = await neg18.crearToken('VPS 18');
    assert.deepEqual(await neg18.ventasPorAsignar(), { disponible: false, ventas: [] }, 'sin la migracion, la app no muestra la bandeja');
    await rechaza(neg18.descartarVentaPorAsignar(1), /20261015000000_ventas_sniper/);
    const ev18 = async (eventos) => (await v18.comoAnon().rpc('registrar_eventos_sniper', { token_sniper: tk18.token, eventos })).data;
    let r18 = await ev18([compraVs('v18_c', S1, 2, 115), publicarVs('v18_p', S1, 2, 128, T0), ventaVs('v18_v', S1, 128, Date.now())]);
    assert.deepEqual([r18.procesados, r18.errores.length], [2, 1]);
    assert.match(r18.errores[0].error, /tipo_evento no valido/);
    const mig19 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261015000000_ventas_sniper.sql'), 'utf8');
    await v18.pg.exec(mig19);
    await v18.pg.exec(mig19);
    r18 = await ev18([ventaVs('v18_v', S1, 128, Date.now())]);
    assert.deepEqual([r18.procesados, r18.eventos[0].por_asignar, r18.eventos[0].neto], [1, false, 125], 'tras la migracion, la misma venta (que no se habia registrado) entra');
    await v18.cerrar();
    ok('publicar guarda la hora de Habbo (ms o ISO; si no, la de llegada); recuperar ya no cruza kekos; las ventas del Sniper cuentan en la ganancia real y revertir limpia vendido_por; la limpieza profunda borra sus ventas por asignar; la migracion entra (dos veces) sobre una base con la 18');

    // ── La hora y el origen de las ventas manuales (migracion 20261016000000) ──
    // (Las ventas del Sniper siguen con vendido_por 'sniper' y la hora de Habbo: lo comprueban
    // las pruebas de arriba, que ya corren sobre esta migracion.)
    const hm = await crearClienteLocal();
    await hm.crearUsuario('hm@prueba.local', 'clave-hm');
    await hm.auth.signInWithPassword({ email: 'hm@prueba.local', password: 'clave-hm' });
    const conexHm = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: hm });
    await conexHm.iniciar();
    const negHm = crearServicioNegocio({ conexion: conexHm, furnidata });
    const loteHm = async (id, b = hm) => (await b.from('compras').select('id,estado,cantidad,keko,vendido_por,vendido_en,fecha_venta').eq('id', id)).data[0];
    const hoyHm = hoyStr();
    const desdeHm = Date.now() - 1000;
    const deAhora = (iso) => Boolean(iso) && new Date(iso).getTime() >= desdeHm && new Date(iso).getTime() <= Date.now() + 1000;
    await negHm.crearKeko('Bodega');
    const mHm = await negHm.crearCompra({ nombre: 'Trono HC', cantidad: 6, precio_compra: 100, keko: 'Bodega', fecha_compra: '2026-09-01' });
    // Venta manual de hoy (una parte del lote): la hora en que se registra y «manual»; lo que queda en mano no se marca.
    let vHm = await negHm.venderEnMano(mHm.furni_id, { cantidad: 1, precio: 150, keko: 'Bodega' });
    let fHm = await loteHm(vHm.ventas[0].venta_id);
    assert.deepEqual([fHm.estado, fHm.vendido_por, fHm.fecha_venta, fHm.keko, deAhora(fHm.vendido_en)], ['vendido', 'manual', hoyHm, 'Bodega', true]);
    assert.deepEqual(Object.values(await loteHm(mHm.id)).slice(2), [5, 'Bodega', null, null, null], 'el lote que sigue en mano no se marca');
    const vendHoy = fHm;
    // De otro dia: «manual», sin inventar la hora.
    vHm = await negHm.venderEnMano(mHm.furni_id, { cantidad: 1, precio: 150, keko: 'Bodega', fecha: '2026-09-20' });
    fHm = await loteHm(vHm.ventas[0].venta_id);
    assert.deepEqual([fHm.vendido_por, fHm.vendido_en, fHm.fecha_venta], ['manual', null, '2026-09-20'], 'una venta de otro dia no inventa la hora');
    // Lo publicado: «Vendido» del Mercadillo (vender_furni, divide el lote) y de un lote entero (vender_lote, sin dividir).
    await negHm.publicarFurni(mHm.furni_id, { cantidad: 3, precio_lista: 200, keko: 'Bodega' });
    vHm = await negHm.venderFurni(mHm.furni_id, { cantidad: 1, keko: 'Bodega' });
    fHm = await loteHm(vHm.ventas[0].venta_id);
    assert.deepEqual([vHm.ventas[0].dividida, fHm.vendido_por, deAhora(fHm.vendido_en)], [true, 'manual', true]);
    const pubHm = (await hm.from('compras').select('id').eq('estado', 'publicado')).data[0];
    const vlHm = await negHm.vender(pubHm.id, {});
    assert.deepEqual([vlHm.dividida, vlHm.venta.vendido_por, deAhora(vlHm.venta.vendido_en)], [false, 'manual', true], 'todo el lote, y v_compras lo expone');
    const viejoHm = await negHm.vender(pubHm.id, {}).catch((e) => e);
    assert.match(String(viejoHm.message), /ya esta vendido/);
    // Una hora en el futuro (reloj del equipo adelantado) queda en la de la base; revertir la limpia.
    const futuro = new Date(Date.now() + 6 * 3600000).toISOString();
    const rFut = await hm.rpc('vender_lote', { p_id: mHm.id, p_precio: 120, p_moneda: 'creditos', p_fecha: hoyHm, p_vendido_en: futuro });
    assert.equal(rFut.error, null);
    fHm = await loteHm(rFut.data.venta_id);
    assert.ok(deAhora(fHm.vendido_en), 'una hora futura queda en la de la base');
    await negHm.revertirVenta(fHm.id);
    assert.deepEqual(Object.values(await loteHm(fHm.id)).slice(1), ['comprado', 1, 'Bodega', null, null, null], 'revertir limpia la hora y el origen');
    // Si se cambia el dia de una venta, su hora (la de aquel dia) se va; si no cambia, se queda.
    assert.ok(deAhora((await negHm.actualizarCompra(vendHoy.id, { fecha_venta: hoyHm, notas: 'trade con Ana' })).vendido_en));
    assert.deepEqual([(await negHm.actualizarCompra(vendHoy.id, { fecha_venta: '2026-09-30' })).vendido_en, (await loteHm(vendHoy.id)).vendido_por], [null, 'manual']);
    // Sin la migracion 20 (una base con la 19): se reintenta sin la hora y nunca se pierde el keko.
    await hm.cerrar();
    const h19 = await crearClienteLocal({ omitir: ['20261016000000_hora_ventas_manuales.sql', '20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await h19.crearUsuario('h19@prueba.local', 'clave-h19');
    await h19.auth.signInWithPassword({ email: 'h19@prueba.local', password: 'clave-h19' });
    const conexH19 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: h19 });
    await conexH19.iniciar();
    const negH19 = crearServicioNegocio({ conexion: conexH19, furnidata });
    const estH19 = await crearServicioInstalacion().comprobar(h19.comoAnon());
    assert.deepEqual([estH19.completa, estH19.siguiente], [false, '20261016000000_hora_ventas_manuales.sql'], 'el asistente ve que falta la 20');
    await negH19.crearKeko('Bodega');
    await negH19.crearKeko('KekoB');
    const bH19 = await negH19.crearCompra({ nombre: 'Trono HC', cantidad: 4, precio_compra: 100, keko: 'KekoB', fecha_compra: '2026-08-01' });
    const aH19 = await negH19.crearCompra({ furni_id: bH19.furni_id, cantidad: 4, precio_compra: 100, keko: 'Bodega', fecha_compra: '2026-09-01' });
    vHm = await negH19.venderEnMano(aH19.furni_id, { cantidad: 1, precio: 150, keko: 'Bodega' });
    fHm = await loteHm(vHm.ventas[0].venta_id, h19);
    assert.deepEqual([vHm.ventas[0].lote_id, fHm.keko, fHm.vendido_por, fHm.vendido_en], [aH19.id, 'Bodega', null, null], 'venta manual sin la 20: del keko elegido, como en la 1.8.0');
    await negH19.publicarFurni(aH19.furni_id, { cantidad: 2, precio_lista: 200, keko: 'Bodega' });
    await negH19.publicarFurni(aH19.furni_id, { cantidad: 2, precio_lista: 200, keko: 'KekoB' });
    vHm = await negH19.venderFurni(aH19.furni_id, { cantidad: 1, keko: 'Bodega' });
    assert.deepEqual([(await loteHm(vHm.ventas[0].venta_id, h19)).keko, (await loteHm(vHm.ventas[0].venta_id, h19)).vendido_en], ['Bodega', null],
      '«Vendido» desde un keko sin la 20: solo ese keko (el reintento sin la hora no pide la migracion 18)');
    vHm = await negH19.vender(vHm.ventas[0].lote_id, { cantidad: 1 });
    assert.deepEqual([vHm.venta.keko, vHm.venta.vendido_por, vHm.venta.vendido_en], ['Bodega', null, null]);
    // Con la migracion (dos veces): las ventas de hoy ya traen hora.
    const mig20 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261016000000_hora_ventas_manuales.sql'), 'utf8');
    await h19.pg.exec(mig20);
    await h19.pg.exec(mig20);
    assert.equal((await crearServicioInstalacion().comprobar(h19.comoAnon())).siguiente, '20261017000000_regreso_mercadillo.sql', 'el asistente ya ve la 20');
    vHm = await negH19.venderFurni(aH19.furni_id, { cantidad: 1, keko: 'KekoB' });
    fHm = await loteHm(vHm.ventas[0].venta_id, h19);
    assert.deepEqual([fHm.keko, fHm.vendido_por, deAhora(fHm.vendido_en)], ['KekoB', 'manual', true], 'tras la migracion, la venta de hoy trae su hora');
    const firmas = (await h19.pg.query("select count(*)::int as n from pg_proc where proname in ('vender_lote', 'vender_furni', 'vender_en_mano') and pronamespace = 'public'::regnamespace")).rows[0].n;
    assert.equal(firmas, 3, 'una sola firma de cada funcion (las viejas se borran)');
    await h19.cerrar();
    ok('ventas manuales: guardan «manual» y, si son de hoy, la hora en que se registran (de otro dia, sin hora; una hora futura queda en la de la base; cambiar el dia la quita; revertir limpia); sin la migracion 20 se venden igual, sin hora y sin perder el keko; la migracion entra (dos veces) sobre una base con la 19');

    // ── Historial contra la base: cada venta gana lo mismo que en el Inventario y los totales son los del Resumen ──
    const hb = await crearClienteLocal();
    await hb.crearUsuario('hb@prueba.local', 'clave-hb');
    await hb.auth.signInWithPassword({ email: 'hb@prueba.local', password: 'clave-hb' });
    const conexHb = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: hb });
    await conexHb.iniciar();
    const negHb = crearServicioNegocio({ conexion: conexHb, furnidata });
    const tkHb = await negHb.crearToken('VPS Historial');
    assert.equal((await hb.comoAnon().rpc('auditar_inventario', { token_sniper: tkHb.token, keko: 'Sol_Demo', hotel: 'es', inventario: [] })).error, null);
    const evHb = async (eventos) => (await hb.comoAnon().rpc('registrar_eventos_sniper', { token_sniper: tkHb.token, eventos })).data;
    // El Sniper: compra 3 a 115, publica a 128 y vende 2 (a 128 y a 140); una venta de un furni sin registrar queda por asignar.
    assert.equal((await evHb([compraVs('hb_c1', S1, 3, 115), publicarVs('hb_p1', S1, 3, 128, T0)])).procesados, 2);
    assert.equal((await evHb([ventaVs('hb_v1', S1, 128, T0 + H), ventaVs('hb_v2', S1, 140, T0 + 2 * H), ventaVs('hb_v3', 990777, 50, T0 + H)])).por_asignar, 1);
    // A mano, en Bodega (costo con decimales): «Vendido» del Mercadillo hoy, un tradeo en lingos y una venta de otro dia.
    await negHb.crearKeko('Bodega');
    const tHb = await negHb.crearCompra({ nombre: 'Trono HC', cantidad: 5, precio_compra: 22.5, keko: 'Bodega', fecha_compra: '2026-09-01' });
    await negHb.publicarFurni(tHb.furni_id, { cantidad: 2, precio_lista: 61, keko: 'Bodega' });
    const vfHb = await negHb.venderFurni(tHb.furni_id, { cantidad: 2, keko: 'Bodega' });
    const vlHb = await negHb.venderEnMano(tHb.furni_id, { cantidad: 2, precio: 3, moneda: 'lingos', keko: 'Bodega' });
    const voHb = await negHb.venderEnMano(tHb.furni_id, { cantidad: 1, precio: 40, keko: 'Bodega', fecha: '2026-09-20' });
    // Publicado a mano a dos precios y con costos distintos (el segundo, con decimales): cada fila tiene que cuadrar.
    const sHb = await negHb.crearCompra({ nombre: 'Silla HC', cantidad: 3, precio_compra: 30, keko: 'Bodega' });
    await negHb.crearCompra({ nombre: 'Silla HC', cantidad: 2, precio_compra: 22.5, keko: 'Bodega' });
    await negHb.publicarFurni(sHb.furni_id, { cantidad: 4, precio_lista: 45, keko: 'Bodega' });
    await negHb.publicarFurni(sHb.furni_id, { cantidad: 1, precio_lista: 19, keko: 'Bodega' });
    // Lo del Excel: vendido, sin dia ni marca.
    const exHb = (await hb.pg.query("insert into public.compras (propietario, furni_id, estado, cantidad, moneda_compra, precio_compra, moneda_venta, precio_venta, fuente) select propietario, furni_id, 'vendido', 1, 'creditos', 22.5, 'creditos', 70, 'excel' from public.compras where id = $1 returning id", [tHb.id])).rows[0].id;
    const historialHb = async () => {
      const [compras, pend, furnis, resumen] = await Promise.all([negHb.listarCompras(), negHb.ventasPorAsignar(), negHb.listarFurnis(), negHb.resumen()]);
      return { compras, furnis, resumen, filas: hist.filasHistorial(compras, pend.ventas, furnis) };
    };
    const cuadra = async (cuando) => {
      const { compras, furnis, resumen, filas } = await historialHb();
      const casi = (a, b, que) => assert.ok(Math.abs(Number(a) - Number(b)) < 1e-9, `${cuando}: ${que} (${a} vs ${b})`);
      for (const x of filas.filter((y) => y.tipo === 'lote')) {
        casi(x.ganancia, compras.find((l) => l.id === x.id).ganancia_cr, `la ganancia del lote ${x.id} es la del Inventario`);
        casi(x.entro - x.costo, x.ganancia, `entro - costo = ganancia en el lote ${x.id}`);
      }
      // Lo publicado tambien cuadra, lote por lote y furni por furni: Entraría total − Costo total = Ganancia esp.
      const pubHb = compras.filter((l) => l.estado === 'publicado');
      assert.ok(pubHb.length >= 2, cuando + ': hay publicados que comprobar');
      for (const l of pubHb) casi(l.precio_neto_cr * l.cantidad - l.costo_total_cr, l.ganancia_cr, `entraria - costo = ganancia esperada en el lote ${l.id}`);
      for (const id of new Set(pubHb.map((l) => l.furni_id))) {
        const ls = pubHb.filter((l) => l.furni_id === id), r = comH.resumenPublicado(ls);
        casi(r.neto, ls.reduce((s, l) => s + l.precio_neto_cr * l.cantidad, 0), `Entraría total del furni ${id}: la fila del Mercadillo = la base`);
        casi(r.neto - r.costo, r.ganancia, `entraria - costo = ganancia esperada del furni ${id}`);
      }
      for (const f of furnis) casi(filas.filter((x) => x.furni_id === f.id && x.tipo === 'lote').reduce((s, x) => s + x.ganancia, 0), f.ganancia_realizada_cr, `la ganancia de ${f.nombre} es la del Mercadillo`);
      const m = hist.metricas(hist.filtrar(filas, { ...hist.FILTROS_INICIALES, rango: 'todo' }));
      const v = resumen.vendido;
      casi(m.entro, v.retorno_cr, 'lo que entro = el retorno de las ventas del Resumen');
      casi(m.ganancia, v.ganancia_cr, 'la ganancia = la del Resumen');
      casi(m.costo, v.costo_cr, 'el costo = el del Resumen');
      casi(m.comision, v.comision_cr, 'la comision pagada = la del Resumen');
      assert.deepEqual([m.ventas, m.unidades], [v.lotes, v.unidades], `${cuando}: ventas y unidades`);
      return { filas, m };
    };
    let { filas: filasHb, m: mHb } = await cuadra('al registrar');
    assert.deepEqual([mHb.ventas, mHb.porAsignar, mHb.sniper.ventas, mHb.manual.ventas], [6, 1, 2, 4]);
    const loteHb = (id) => filasHb.find((x) => x.tipo === 'lote' && x.id === id);
    const s128 = filasHb.find((x) => x.origen === 'sniper' && x.precio === 128);
    assert.deepEqual([s128.conHora, s128.momento, s128.comision, s128.entro, s128.ganancia, s128.keko], [true, T0 + H, 3, 125, 10, 'Sol_Demo'], 'la del Sniper: su hora, 128 pagados, 125 netos');
    const mf = loteHb(vfHb.ventas[0].venta_id);
    const com61 = comH.calcularComision(61);
    assert.deepEqual([mf.registro, mf.conHora, mf.dia, mf.cantidad, mf.precio, mf.comision, mf.entro, mf.ganancia], ['manual', true, hoyStr(), 2, 61, 2 * com61, 2 * (61 - com61), 2 * (61 - com61 - 22.5)],
      '«Vendido» a mano de hoy (2 und): con hora; el precio c/u es el de lista que pago el comprador; la comision, de las dos');
    const ml = loteHb(vlHb.ventas[0].venta_id);
    assert.deepEqual([ml.moneda, ml.precio, ml.cantidad, ml.entro, ml.costo, ml.ganancia, ml.mercadillo], ['lingos', 3, 2, 300, 45, 255, false], 'tradeo en lingos a la tasa de 50');
    const mo = loteHb(voHb.ventas[0].venta_id);
    assert.deepEqual([mo.registro, mo.conHora, mo.dia], ['manual', false, '2026-09-20'], 'de otro dia: sin hora');
    assert.deepEqual([loteHb(exHb).registro, loteHb(exHb).dia], ['excel', null]);
    const pHb = filasHb.find((x) => x.tipo === 'por_asignar');
    assert.deepEqual([pHb.origen, pHb.precio, pHb.ganancia, pHb.keko], ['por_asignar', 50, null, 'Sol_Demo']);
    assert.ok(!hist.filtrar(filasHb, hist.FILTROS_INICIALES, Date.now()).some((x) => x.id === exHb && x.tipo === 'lote'), 'lo del Excel (sin dia) no entra en «30 dias»');
    // Con otra tasa del Lingo, el tradeo vale otra cosa en creditos y todo sigue cuadrando; deshacer una venta la saca.
    await negHb.fijarTasa(60);
    ({ filas: filasHb } = await cuadra('con la tasa en 60'));
    assert.equal(loteHb(vlHb.ventas[0].venta_id).entro, 360);
    await negHb.revertirVenta(vfHb.ventas[0].venta_id);
    ({ filas: filasHb, m: mHb } = await cuadra('tras deshacer una venta'));
    assert.deepEqual([loteHb(vfHb.ventas[0].venta_id), mHb.ventas], [undefined, 5]);
    await hb.cerrar();
    ok('historial contra la base: cada venta (Sniper, a mano de hoy y de otro dia, tradeo en lingos, Excel) gana lo mismo que en el Inventario y el Mercadillo, y los totales son los del Resumen al centimo, tambien con otra tasa y tras deshacer una venta; las por asignar aparte');

    // ── El Resumen nuevo contra la base: lo de ahora y lo realizado dan lo mismo que el Resumen viejo ──
    const tb = await crearClienteLocal();
    await tb.crearUsuario('tb@prueba.local', 'clave-tb');
    await tb.auth.signInWithPassword({ email: 'tb@prueba.local', password: 'clave-tb' });
    const conexTb = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: tb });
    await conexTb.iniciar();
    const negTb = crearServicioNegocio({ conexion: conexTb, furnidata });
    const tkTb = await negTb.crearToken('VPS Tablero');
    assert.equal((await tb.comoAnon().rpc('auditar_inventario', { token_sniper: tkTb.token, keko: 'Sol_Demo', hotel: 'es', inventario: [] })).error, null);
    const evTb = (eventos) => enSuMomento(tb.pg, eventos, async () => (await tb.comoAnon().rpc('registrar_eventos_sniper', { token_sniper: tkTb.token, eventos })).data);
    // El Sniper en Sol_Demo: compra 4 a 115; publica 2 a 128 hace 8 dias (caducadas) y 1 hace una hora;
    // vende 1 (la mas antigua). Queda 1 por revisar, 1 caducada y 1 vigente.
    assert.equal((await evTb([compraVs('tb_c1', S1, 4, 115), publicarVs('tb_p1', S1, 2, 128, Date.now() - 8 * 24 * H), publicarVs('tb_p2', S1, 1, 128, Date.now() - H)])).procesados, 3);
    assert.equal((await evTb([ventaVs('tb_v1', S1, 128, Date.now() - 30 * 60000)])).procesados, 1);
    // A mano en Bodega: Trono HC (comprado el 1-sep: dormido), una venta del Mercadillo y un tradeo en lingos;
    // un Dragon Hanami publicado con perdida; y sin keko, unas Alas compradas en lingos.
    await negTb.crearKeko('Bodega');
    const tTb = await negTb.crearCompra({ nombre: 'Trono HC', cantidad: 5, precio_compra: 22.5, keko: 'Bodega', fecha_compra: '2026-09-01' });
    await negTb.publicarFurni(tTb.furni_id, { cantidad: 2, precio_lista: 61, keko: 'Bodega' });
    const vfTb = await negTb.venderFurni(tTb.furni_id, { cantidad: 1, keko: 'Bodega' });
    await negTb.venderEnMano(tTb.furni_id, { cantidad: 1, precio: 3, moneda: 'lingos', keko: 'Bodega' });
    const hTb = await negTb.crearCompra({ nombre: 'Dragón Hanami', cantidad: 1, precio_compra: 650, keko: 'Bodega' });
    await negTb.publicarFurni(hTb.furni_id, { cantidad: 1, precio_lista: 600, keko: 'Bodega' });
    await negTb.crearCompra({ nombre: 'Alas Brillantes', cantidad: 2, precio_compra: 1, moneda_compra: 'lingos' });
    const datosTb = async () => {
      const [compras, pend, furnis, resumen, kekos, aud] = await Promise.all([negTb.listarCompras(), negTb.ventasPorAsignar(), negTb.listarFurnis(), negTb.resumen(), negTb.listarKekos(), negTb.resumenAuditoria()]);
      return { compras, furnis, resumen, kekos: kekos.kekos, aud, pend, filas: hist.filasHistorial(compras, pend.ventas, furnis) };
    };
    const cuadraTb = async (cuando) => {
      const d = await datosTb();
      const t = tab.tablero({ compras: d.compras, filas: d.filas, kekos: d.kekos, auditoria: d.aud, porAsignar: d.pend }, { keko: 'todos', periodo: 'todo' }, Date.now());
      const r = d.resumen;
      const casi = (a, b, que) => assert.ok(Math.abs(Number(a) - Number(b)) < 1e-9, `${cuando}: ${que} (${a} vs ${b})`);
      casi(t.capital.publicado.costo, r.publicado.costo_cr, 'lo publicado cuesta lo mismo');
      casi(t.porCobrar.ganancia, r.publicado.ganancia_cr, 'por cobrar = la ganancia esperada');
      casi(t.porCobrar.entraria, r.publicado.retorno_cr, 'lo que te entraria');
      casi(t.porCobrar.comision, r.publicado.comision_cr, 'la comision que falta');
      casi(t.porCobrar.margen, r.publicado.margen, 'el margen');
      casi(t.capital.mano.costo, r.en_mano.costo_cr, 'en mano');
      casi(t.capital.revisar.costo, r.por_revisar.costo_cr, 'por revisar');
      casi(t.realizado.entro, r.vendido.retorno_cr, 'lo que entro');
      casi(t.realizado.ganancia, r.vendido.ganancia_cr, 'la ganancia realizada');
      casi(t.realizado.costo, r.vendido.costo_cr, 'el costo de lo vendido');
      casi(t.realizado.comision, r.vendido.comision_cr, 'la comision pagada');
      assert.deepEqual([t.capital.mano.unidades, t.capital.revisar.unidades, t.capital.publicado.unidades, t.realizado.unidades],
        [r.en_mano.unidades, r.por_revisar.unidades, r.publicado.unidades, r.vendido.unidades], `${cuando}: unidades`);
      assert.deepEqual(tab.perdidas(d.compras).map((g) => g.furni_id), r.datos.perdidas.map((f) => f.id), `${cuando}: los furnis con perdida son los del Mercadillo`);
      casi(t.curva.puntos[t.curva.puntos.length - 1].acumulado, r.vendido.ganancia_cr, 'la curva termina en la ganancia realizada');
      casi(t.porKeko.reduce((s, k) => s + k.capital, 0), t.capital.total.costo, 'por keko: el capital');
      casi(t.porKeko.reduce((s, k) => s + k.porCobrar, 0), t.porCobrar.ganancia, 'por keko: por cobrar');
      casi(t.porKeko.reduce((s, k) => s + k.realizada, 0), t.realizado.ganancia, 'por keko: lo realizado');
      return { d, t };
    };
    let { d: dTb, t: tTab } = await cuadraTb('al registrar');
    assert.deepEqual(tTab.porKeko.map((k) => [k.nombre, k.origen]), [['Bodega', 'manual'], ['Sol_Demo', 'sniper'], [null, 'sin']]);
    assert.ok(tTab.porKeko[1].inventario_en, 'Sol_Demo trae la hora de su ultimo inventario');
    assert.deepEqual(tTab.atencion.map((a) => [a.tipo, a.n]), [['perdida', 1], ['por_revisar', 1], ['auditoria', 1], ['caducadas', 1]], 'la bandeja: la perdida, lo por revisar, la diferencia de la Auditoria (la foto vacia de Sol_Demo no trae lo por revisar) y la caducada del Sniper');
    assert.deepEqual(tTab.destacados.dormido.lotes.map((x) => x.lote.nombre), ['Trono HC'], 'el Trono comprado el 1 de septiembre esta dormido');
    const bodegaTb = tab.tablero({ compras: dTb.compras, filas: dTb.filas, kekos: dTb.kekos, auditoria: dTb.aud, porAsignar: dTb.pend }, { keko: 'bodega', periodo: '30' }, Date.now());
    assert.deepEqual([bodegaTb.atencion.map((a) => a.tipo), bodegaTb.realizado.ventas, bodegaTb.capital.publicado.unidades], [['perdida'], 2, 2], 'Bodega: su perdida, sus 2 ventas de hoy y lo suyo publicado');
    // Con otra tasa del Lingo (las Alas y el tradeo valen otra cosa) y tras deshacer una venta, todo sigue cuadrando.
    await negTb.fijarTasa(60);
    ({ d: dTb, t: tTab } = await cuadraTb('con la tasa en 60'));
    assert.equal(tab.cifraDoble(tTab.capital.total.costo, { tasa: dTb.resumen.tasa }).titulo.endsWith('(1 L = 60 c)'), true);
    await negTb.revertirVenta(vfTb.ventas[0].venta_id);
    await cuadraTb('tras deshacer una venta');
    await tb.cerrar();
    ok('Resumen nuevo contra la base: capital, por cobrar, ventas, perdidas y unidades iguales al Resumen viejo al centimo (tambien con otra tasa del Lingo y tras deshacer una venta); por keko suma el total; la bandeja y el capital dormido con datos reales; un keko solo ve lo suyo');

    // ── Lo que vuelve del Mercadillo (migracion 20261017000000) ──
    // Una oferta dura 168 h. Si vence, el furni vuelve al inventario sin que el Sniper avise:
    // la foto lo prueba. Lo caducado del mismo keko vuelve solo; lo demas, con un clic.
    const rm = await crearClienteLocal();
    await rm.crearUsuario('rm@prueba.local', 'clave-rm');
    await rm.auth.signInWithPassword({ email: 'rm@prueba.local', password: 'clave-rm' });
    const conexRm = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: rm });
    await conexRm.iniciar();
    const negRm = crearServicioNegocio({ conexion: conexRm, furnidata });
    const anonRm = rm.comoAnon();
    const tkRm = await negRm.crearToken('VPS Regresos');
    const fotoRm = async (inventario, keko = 'Sol_Demo', token = tkRm.token) => {
      const r = await anonRm.rpc('auditar_inventario', { token_sniper: token, keko, hotel: 'es', inventario });
      assert.equal(r.error, null);
      return r.data;
    };
    const evRm = (eventos, token = tkRm.token) => enSuMomento(rm.pg, eventos, async () => (await anonRm.rpc('registrar_eventos_sniper', { token_sniper: token, eventos })).data);
    const lotesRm = async (sprite) => (await rm.pg.query('select c.id, c.estado, c.cantidad, c.keko, c.numero_ltd, c.publicado_por from public.compras c '
      + 'join public.furnis f on f.id = c.furni_id where f.sprite_id = $1 order by c.id', [sprite])).rows;
    const loteDe = async (sprite, id) => (await lotesRm(sprite)).find((l) => l.id === id);
    const filaRm = async (sprite) => (await negRm.auditoria('Sol_Demo')).filas.find((x) => x.sprite_id === sprite);
    const devolverRm = (furni, cantidad = null) => rm.rpc('devolver_del_mercadillo', { p_keko: 'Sol_Demo', p_furni_id: furni, p_cantidad: cantidad });
    const DIA = 24 * H;
    const hace = (dias) => Date.now() - dias * DIA;
    const envejecer = (id, dias) => rm.pg.query('update public.compras set publicado_en = $2 where id = $1', [id, new Date(hace(dias)).toISOString()]);
    await fotoRm([]);

    // A) Publicado por el Sniper hace 8 dias y la foto lo trae: vuelve solo, a su lote de origen.
    const RA = 991001;
    let rRm = await evRm([compraVs('rm_ca', RA, 3, 100)]);
    const furniA = rRm.eventos[0].furni_id;
    await negRm.activarPendientes({ furni_id: furniA });
    rRm = await evRm([publicarVs('rm_pa', RA, 2, 150, hace(8))]);
    const pubRA = rRm.eventos[0].lotes[0].lote_id;
    const origenA = rRm.eventos[0].lotes[0].origen_id;
    let fRm = await fotoRm([{ sprite_id: RA, cantidad: 2 }]);
    assert.equal(fRm.regresos.length, 1);
    const regA = fRm.regresos[0];
    assert.deepEqual([regA.furni_id, regA.keko, regA.cantidad, regA.causa, regA.automatico, regA.lotes[0].desde_lote, regA.lotes[0].hacia_lote, regA.lotes[0].publicado_por],
      [furniA, 'Sol_Demo', 1, 'caducada', true, pubRA, origenA, 'sniper']);
    assert.deepEqual((await lotesRm(RA)).map((l) => [l.id, l.estado, l.cantidad]), [[origenA, 'comprado', 2], [pubRA, 'publicado', 1]],
      'solo hasta el sobrante: una vuelve a su lote de origen y la otra sigue publicada');
    assert.equal(fRm.resumen.sobrantes, 0, 'no llega a la Auditoria');
    const bitRm = (await rm.from('eventos_sniper').select('id_externo,tipo_evento,cantidad,token_id,datos,resultado').eq('tipo_evento', 'recuperar')).data;
    assert.deepEqual([bitRm.length, bitRm[0].token_id, bitRm[0].cantidad, bitRm[0].datos.automatico, bitRm[0].datos.causa, bitRm[0].resultado.furni_id],
      [1, tkRm.id, 1, true, 'caducada', furniA], 'queda en la bitacora como un recuperar automatico');
    assert.match(bitRm[0].id_externo, /^reg_\d+_\d+$/);
    fRm = await fotoRm([{ sprite_id: RA, cantidad: 2 }]);
    assert.deepEqual([fRm.regresos, (await lotesRm(RA)).map((l) => l.cantidad)], [[], [2, 1]], 'la misma foto otra vez no devuelve nada mas');
    const audRA = await negRm.auditoria('Sol_Demo');
    assert.deepEqual(audRA.volvieron.map((v) => [v.furni_id, v.cantidad, v.lotes, v.causa]), [[furniA, 1, [origenA], 'caducada']], 'la Auditoria dice lo que volvio solo (y a que lote)');
    // Si su lote de origen sigue «por revisar», no se mete en el: vuelve como lote aparte, ya revisado.
    const RA2 = 991010;
    rRm = await evRm([compraVs('rm_ca2', RA2, 2, 100), publicarVs('rm_pa2', RA2, 1, 150, hace(8))]);
    await fotoRm([{ sprite_id: RA2, cantidad: 2 }]);
    assert.deepEqual((await rm.pg.query('select c.estado, c.cantidad, c.pendiente from public.compras c join public.furnis f on f.id = c.furni_id where f.sprite_id = $1 order by c.id', [RA2])).rows
      .map((l) => [l.estado, l.cantidad, l.pendiente]), [['comprado', 1, true], ['comprado', 1, false]]);

    // B) Publicado hace 2 dias: no vuelve solo (pudo entrar otra unidad igual por un tradeo con la
    //    oferta abierta). La fila del sobrante lo dice y «Volvió del Mercadillo» lo devuelve, hasta el sobrante.
    const RB = 991002;
    rRm = await evRm([compraVs('rm_cb', RB, 2, 50), publicarVs('rm_pb', RB, 2, 80, hace(2))]);
    const furniB = rRm.eventos[0].furni_id;
    const pubRB = rRm.eventos[1].lotes[0].lote_id;
    fRm = await fotoRm([{ sprite_id: RB, cantidad: 1 }]);
    assert.deepEqual(fRm.regresos, []);
    const filaB = await filaRm(RB);
    assert.deepEqual([filaB.categoria, filaB.diferencia, filaB.publicadas.unidades, filaB.publicadas.caducadas, filaB.publicadas.devolvibles],
      ['sobrante', 1, 2, 0, 2], 'la fila del sobrante trae lo que hay publicado');
    assert.deepEqual([filaB.publicadas.lotes[0].lote_id, filaB.publicadas.lotes[0].caducada, filaB.publicadas.lotes[0].publicado_por], [pubRB, false, 'sniper']);
    let dRm = await devolverRm(furniB, 2);
    assert.match(dRm.error.message, /solo tiene 1 unidad/);
    dRm = await devolverRm(furniB);
    assert.deepEqual([dRm.error, dRm.data.cantidad, dRm.data.lotes[0].desde_lote], [null, 1, pubRB]);
    assert.deepEqual((await lotesRm(RB)).map((l) => [l.estado, l.cantidad, l.keko]), [['publicado', 1, 'Sol_Demo'], ['comprado', 1, 'Sol_Demo']]);
    assert.equal(await filaRm(RB), undefined, 'ya cuadra');
    dRm = await devolverRm(furniB);
    assert.match(dRm.error.message, /no tiene unidades de más/, 'sin sobrante en la foto no hay prueba: no se toca');
    await rechaza(negRm.retirarLote(pubRB), /sigue vigente/);

    // C) Caducada, pero la foto no la trae (sigue en «Mis ofertas» o se vendio): no se toca. Desde la
    //    app ya se puede retirar: una oferta vencida no puede estar a la venta.
    const RC = 991003;
    rRm = await evRm([compraVs('rm_cc', RC, 1, 30), publicarVs('rm_pc', RC, 1, 60, hace(9))]);
    const pubRC = rRm.eventos[1].lotes[0].lote_id;
    fRm = await fotoRm([]);
    assert.deepEqual([fRm.regresos, (await loteDe(RC, pubRC)).estado], [[], 'publicado']);
    await negRm.retirarLote(pubRC);
    assert.deepEqual([(await loteDe(RC, pubRC)).estado, (await loteDe(RC, pubRC)).publicado_por], ['comprado', null], '«Retirar» acepta lo del Sniper ya caducado');

    // D) Lo caducado de OTRO keko nunca vuelve con la foto de este, ni se ofrece.
    const tkOtro = await negRm.crearToken('VPS Otro');
    await fotoRm([], 'Otro', tkOtro.token);
    assert.deepEqual((await negRm.auditoria('Otro')).volvieron, [], 'la linea verde: solo lo de su keko');
    const RD = 991004;
    await evRm([compraVs('rm_cd', RD, 1, 20), publicarVs('rm_pd', RD, 1, 40, hace(8))], tkOtro.token);
    fRm = await fotoRm([{ sprite_id: RD, cantidad: 1 }]);
    assert.deepEqual([fRm.regresos, (await lotesRm(RD))[0].estado, (await lotesRm(RD))[0].keko], [[], 'publicado', 'Otro']);
    assert.deepEqual([(await filaRm(RD)).categoria, (await filaRm(RD)).publicadas.unidades], ['sobrante', 0]);

    // E) Un LTD vuelve solo si la foto trae SU numero.
    const RE = 991005;
    rRm = await evRm([compraVs('rm_ce', RE, 1, 500, { numero_ltd: 45 }), publicarVs('rm_pe', RE, 1, 900, hace(8))]);
    fRm = await fotoRm([{ sprite_id: RE, cantidad: 1, ltds: [46] }]);
    assert.deepEqual([fRm.regresos, (await lotesRm(RE))[0].estado], [[], 'publicado'], 'con otro numero, no');
    const filaE = await filaRm(RE);
    assert.deepEqual([filaE.publicadas.unidades, filaE.publicadas.devolvibles, filaE.publicadas.lotes[0].devolvible], [1, 0, false]);
    assert.match((await devolverRm(rRm.eventos[0].furni_id)).error.message, /No hay unidades publicadas/, '«Volvió del Mercadillo» tampoco toma un LTD con otro numero');
    fRm = await fotoRm([{ sprite_id: RE, cantidad: 1, ltds: [45] }]);
    assert.deepEqual([fRm.regresos.length, (await lotesRm(RE))[0].estado, (await lotesRm(RE))[0].numero_ltd], [1, 'comprado', 45], 'con su numero, vuelve');

    // F) Lo del Sniper antes que lo publicado a mano (aunque esto sea mas antiguo) y, dentro, lo
    //    publicado hace mas tiempo; una parte divide el lote.
    const RF = 991006;
    rRm = await evRm([compraVs('rm_cf', RF, 5, 10)]);
    const furniF = rRm.eventos[0].furni_id;
    await negRm.activarPendientes({ furni_id: furniF });
    rRm = await evRm([publicarVs('rm_pf1', RF, 3, 20, hace(10)), publicarVs('rm_pf2', RF, 2, 20, hace(9))]);
    const pfR1 = rRm.eventos[0].lotes[0].lote_id;
    const pfR2 = rRm.eventos[1].lotes[0].lote_id;
    await negRm.crearCompra({ furni_id: furniF, cantidad: 1, precio_compra: 10, keko: 'Sol_Demo', fecha_compra: '2026-09-01' });
    await negRm.publicarFurni(furniF, { cantidad: 1, precio_lista: 20, keko: 'Sol_Demo' });
    const pfRm = (await lotesRm(RF)).find((l) => l.publicado_por === 'manual').id;
    await envejecer(pfRm, 12);
    fRm = await fotoRm([{ sprite_id: RF, cantidad: 4 }]);
    assert.deepEqual(fRm.regresos[0].lotes.map((x) => [x.desde_lote, x.cantidad, x.publicado_por]), [[pfR1, 3, 'sniper'], [pfR2, 1, 'sniper']]);
    assert.deepEqual([(await loteDe(RF, pfR2)).estado, (await loteDe(RF, pfR2)).cantidad, (await loteDe(RF, pfRm)).estado], ['publicado', 1, 'publicado'],
      'una parte divide el lote; lo publicado a mano espera');
    assert.equal((await lotesRm(RF)).filter((l) => l.estado === 'comprado').reduce((s, l) => s + l.cantidad, 0), 4);

    // G) Un fantasma que se quito de la auditoria tambien vuelve (las exclusiones no cuentan).
    const RG = 991007;
    rRm = await evRm([compraVs('rm_cg', RG, 1, 10), publicarVs('rm_pg', RG, 1, 20, hace(1))]);
    const pubRG = rRm.eventos[1].lotes[0].lote_id;
    await fotoRm([{ sprite_id: RG, cantidad: 1 }]);
    const filaRG = await filaRm(RG);
    await negRm.excluirDeAuditoria({ keko: 'Sol_Demo', sprite_id: RG, tipo: 'suelo', unidades: 1, habbo: filaRG.habbo, app: filaRG.app });
    assert.equal(await filaRm(RG), undefined, 'quitado de la auditoria');
    await envejecer(pubRG, 8);
    fRm = await fotoRm([{ sprite_id: RG, cantidad: 1 }]);
    assert.deepEqual([fRm.regresos.length, (await loteDe(RG, pubRG)).estado], [1, 'comprado']);

    // H) Lo publicado sin keko no vuelve solo (nada prueba donde esta): se ofrece y, al devolverlo,
    //    pasa al keko de la foto.
    const RH = 991008;
    rRm = await evRm([compraVs('rm_ch', RH, 1, 10)]);
    const furniH = rRm.eventos[0].furni_id;
    await negRm.crearCompra({ furni_id: furniH, cantidad: 1, precio_compra: 12, fecha_compra: '2026-09-01' });
    await negRm.publicarFurni(furniH, { cantidad: 1, precio_lista: 30, sin_keko: true });
    const pubRH = (await lotesRm(RH)).find((l) => l.estado === 'publicado').id;
    await envejecer(pubRH, 8);
    fRm = await fotoRm([{ sprite_id: RH, cantidad: 2 }]);
    assert.deepEqual([fRm.regresos, (await loteDe(RH, pubRH)).estado], [[], 'publicado'], 'sin keko: no vuelve solo');
    const filaH = await filaRm(RH);
    assert.deepEqual([filaH.diferencia, filaH.publicadas.unidades, filaH.publicadas.caducadas, filaH.publicadas.lotes[0].keko], [1, 1, 1, null]);
    assert.equal((await devolverRm(furniH)).error, null);
    assert.deepEqual([(await loteDe(RH, pubRH)).estado, (await loteDe(RH, pubRH)).keko], ['comprado', 'Sol_Demo'], 'pasa al keko de la foto');

    // I) «Retirar» del furni: lo tuyo primero (como siempre) y despues lo del Sniper ya caducado;
    //    lo del Sniper con la oferta vigente, nunca.
    const RI = 991009;
    rRm = await evRm([compraVs('rm_ci', RI, 3, 10), publicarVs('rm_pi1', RI, 1, 20, hace(8)), publicarVs('rm_pi2', RI, 1, 20, hace(1))]);
    const furniI = rRm.eventos[0].furni_id;
    const piCad = rRm.eventos[1].lotes[0].lote_id;
    const piVig = rRm.eventos[2].lotes[0].lote_id;
    await negRm.activarPendientes({ furni_id: furniI });
    await negRm.publicarFurni(furniI, { cantidad: 1, precio_lista: 20, keko: 'Sol_Demo' });
    const piMan = (await lotesRm(RI)).find((l) => l.publicado_por === 'manual').id;
    let rfRm = await negRm.retirarFurni(furniI, { cantidad: 1, keko: 'Sol_Demo' });
    assert.equal(rfRm.lotes[0].desde_lote, piMan, 'lo tuyo primero, aunque lo del Sniper sea mas antiguo');
    rfRm = await negRm.retirarFurni(furniI, { cantidad: 1, keko: 'Sol_Demo' });
    assert.equal(rfRm.lotes[0].desde_lote, piCad, 'despues, lo del Sniper con la oferta caducada');
    await rechaza(negRm.retirarFurni(furniI, { cantidad: 1, keko: 'Sol_Demo' }), /ni del Sniper con la oferta caducada/);
    assert.equal((await loteDe(RI, piVig)).estado, 'publicado', 'la oferta vigente sigue publicada');

    // J) Las 168 h de la base son las de la interfaz; el borde exacto ya caduco; sin fecha, caducada.
    const lotesJs = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'lotes.js')).href);
    const bordes = (await rm.pg.query("select extract(epoch from public.caducidad_mercadillo()) / 3600 as horas, "
      + "public.oferta_caducada(now() - interval '168 hours') as justo, public.oferta_caducada(now() - interval '167 hours 59 minutes') as antes, "
      + 'public.oferta_caducada(null) as sin_fecha')).rows[0];
    assert.deepEqual([Number(bordes.horas), bordes.justo, bordes.antes, bordes.sin_fecha], [lotesJs.CADUCIDAD_MERCADILLO_H, true, false, true]);

    // La clave anon no la usa y otro usuario no toca lo tuyo.
    assert.ok((await anonRm.rpc('devolver_del_mercadillo', { p_keko: 'Sol_Demo', p_furni_id: furniB })).error, 'la clave anon no la usa');
    await rm.crearUsuario('rm2@prueba.local', 'clave-rm2');
    await rm.auth.signInWithPassword({ email: 'rm2@prueba.local', password: 'clave-rm2' });
    assert.match((await devolverRm(furniB)).error.message, /Ese furni no existe/, 'otro usuario no toca lo tuyo');
    await rm.cerrar();
    ok('lo que vuelve del Mercadillo: lo publicado en el keko hace 168 h o mas vuelve solo a Comprado cuando la foto lo trae (a su lote de origen, hasta el sobrante, lo del Sniper primero, un LTD solo con su numero, nunca de otro keko, aunque se hubiera quitado de la auditoria; queda en la bitacora y la misma foto no repite); lo vigente y lo sin keko se ofrecen y «Volvió del Mercadillo» los devuelve solo con la prueba de la foto; «Retirar» acepta lo del Sniper ya caducado; las 168 h son las de la interfaz');

    // Sin la migracion 21 (una base con la 20): la foto entra como siempre, sin regresos. Con la
    // migracion (dos veces), la misma foto devuelve lo caducado.
    const r20 = await crearClienteLocal({ omitir: ['20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await r20.crearUsuario('r20@prueba.local', 'clave-r20');
    await r20.auth.signInWithPassword({ email: 'r20@prueba.local', password: 'clave-r20' });
    const conexR20 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: r20 });
    await conexR20.iniciar();
    const negR20 = crearServicioNegocio({ conexion: conexR20, furnidata });
    const tkR20 = await negR20.crearToken('VPS 20');
    const fotoR20 = async (inventario) => (await r20.comoAnon().rpc('auditar_inventario', { token_sniper: tkR20.token, keko: 'Sol_Demo', hotel: 'es', inventario })).data;
    await fotoR20([]);
    await r20.comoAnon().rpc('registrar_eventos_sniper', { token_sniper: tkR20.token, eventos: [compraVs('r20_c', RA, 1, 100), publicarVs('r20_p', RA, 1, 150, hace(8))] });
    let f20 = await fotoR20([{ sprite_id: RA, cantidad: 1 }]);
    assert.deepEqual([f20.regresos, f20.resumen.sobrantes], [undefined, 1], 'sin la 21: un sobrante, como en la 1.9.0');
    const est20 = await crearServicioInstalacion().comprobar(r20.comoAnon());
    assert.deepEqual([est20.completa, est20.siguiente], [false, '20261017000000_regreso_mercadillo.sql'], 'el asistente ve que falta la 21');
    const sinMig21 = await negR20.devolverDelMercadillo({ keko: 'Sol_Demo', furni_id: 1 }).catch((e) => e);
    assert.deepEqual([sinMig21.code, /20261017000000_regreso_mercadillo/.test(sinMig21.message)], [428, true], '«Volvió del Mercadillo» pide la migracion');
    // «Retirar» lo del Sniper caducado: la base vieja se niega y la app dice que falta la 21. Lo
    // que publicaste tu se retira igual y sus errores no cambian.
    const pub20 = (await r20.from('compras').select('id, furni_id').eq('estado', 'publicado')).data[0];
    const ret20 = await negR20.retirarLote(pub20.id).catch((e) => e);
    const retF20 = await negR20.retirarFurni(pub20.furni_id, { keko: 'Sol_Demo' }).catch((e) => e);
    assert.deepEqual([ret20.code, retF20.code, /20261017000000_regreso_mercadillo/.test(ret20.message), /Lo que publicaste tú se retira igual/.test(retF20.message)],
      [428, 428, true, true], 'sin la 21, «Retirar» de lo del Sniper pide la migracion');
    const man20 = await negR20.crearCompra({ furni_id: pub20.furni_id, cantidad: 1, precio_compra: 90 });
    await negR20.publicarLote(man20.id, { precio_lista: 120 });
    const retMan20 = await negR20.retirarFurni(pub20.furni_id, { sin_keko: true, cantidad: 3 }).catch((e) => e);
    assert.deepEqual([retMan20.code, /Solo hay 1 unidad/.test(retMan20.message)], [400, true], 'un error de lo tuyo no cambia');
    assert.equal((await negR20.retirarFurni(pub20.furni_id, { sin_keko: true })).cantidad, 1, 'lo tuyo se retira sin la 21');
    const mig21 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261017000000_regreso_mercadillo.sql'), 'utf8');
    await r20.pg.exec(mig21);
    await r20.pg.exec(mig21);
    assert.equal((await crearServicioInstalacion().comprobar(r20.comoAnon())).siguiente, '20261018000000_precio_kekos_manuales.sql', 'el asistente ya ve la 21');
    f20 = await fotoR20([{ sprite_id: RA, cantidad: 1 }]);
    assert.deepEqual([f20.regresos.length, f20.resumen.sobrantes], [1, 0], 'con la migracion, la misma foto lo devuelve');
    await r20.cerrar();
    ok('lo que vuelve del Mercadillo sin la migracion 21 (base con la 20): la foto entra como en la 1.9.0 y el asistente pide la 21; «Retirar» de lo del Sniper dice que falta la 21 y lo tuyo se retira igual; la migracion entra (dos veces) y la misma foto devuelve lo caducado');

    // ── El precio de lo publicado en un keko manual (migracion 20261018000000, v2.1.0) ──
    // Solo en un keko manual (en uno con Sniper lo controla el Sniper); de lo publicado hace mas
    // tiempo a lo mas nuevo; una parte divide el lote; la fecha de publicacion no cambia.
    const pmk = await crearClienteLocal();
    await pmk.crearUsuario('pmk@prueba.local', 'clave-pmk');
    await pmk.auth.signInWithPassword({ email: 'pmk@prueba.local', password: 'clave-pmk' });
    const conexPm = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: pmk });
    await conexPm.iniciar();
    const negPm = crearServicioNegocio({ conexion: conexPm, furnidata });
    const kekPm = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'kekos.js')).href);
    const prePm = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'precio.js')).href);
    const HPm = 3600000;
    await negPm.crearKeko('zBodega');
    const tkPm = await negPm.crearToken('VPS Ux');
    assert.equal((await pmk.comoAnon().rpc('auditar_inventario', { token_sniper: tkPm.token, keko: 'Sol_Demo', hotel: 'es', inventario: [] })).error, null);
    const esManualPm = async (k) => (await pmk.rpc('es_keko_manual', { p_keko: k })).data;
    assert.deepEqual([await esManualPm('zBodega'), await esManualPm(' ZBODEGA '), await esManualPm('Sol_Demo'), await esManualPm('sol_demo'), await esManualPm('Bodega nueva'), await esManualPm(''), await esManualPm(null)],
      [true, true, false, false, true, false, false], 'es_keko_manual: el de listar_kekos (un Sniper lo aprendio o mando su inventario), sin distinguir mayusculas; sin nombre, no');
    // Un keko que solo aprendio un token (sin inventario) y otro con inventario pero sin token: de Sniper los dos.
    await negPm.crearToken('VPS solo token');
    await pmk.pg.query("update public.tokens_sniper set keko = 'SoloToken' where nombre = 'VPS solo token'");
    const tkFotoPm = await negPm.crearToken('VPS solo foto');
    assert.equal((await pmk.comoAnon().rpc('auditar_inventario', { token_sniper: tkFotoPm.token, keko: 'SoloFoto', hotel: 'es', inventario: [] })).error, null);
    await pmk.pg.query("update public.tokens_sniper set keko = null where nombre = 'VPS solo foto'");
    assert.deepEqual([await esManualPm('SoloToken'), await esManualPm('solofoto')], [false, false], 'basta con el token o con el inventario');
    const listaPm = await negPm.listarKekos();
    const snPm = kekPm.clavesSniper(listaPm.kekos);
    for (const k of listaPm.kekos) assert.equal(kekPm.enKekoManual({ keko: k.nombre }, snPm), await esManualPm(k.nombre), k.nombre + ': la app y la base dicen lo mismo');

    // Tres lotes del mismo furni publicados en zBodega: 2 und a 360 (hace 12 dias), 1 a 360 (hace 10) y 2 a 420 (hace 3).
    const alas = await negPm.crearFurni({ nombre: 'Alas Brillantes' });
    const publicarPm = async (cantidad, costo, lista, dias, keko = 'zBodega') => {
      const c = await negPm.crearCompra({ furni_id: alas.id, cantidad, precio_compra: costo, keko, fecha_compra: '2026-09-01' });
      await negPm.publicarLote(c.id, { precio_lista: lista });
      await pmk.pg.query('update public.compras set publicado_en = $2 where id = $1', [c.id, new Date(Date.now() - dias * 24 * HPm).toISOString()]);
      return c.id;
    };
    const lA = await publicarPm(2, 260, 360, 12);
    const lB = await publicarPm(1, 280, 360, 10);
    const lC = await publicarPm(2, 300, 420, 3);
    const lotesPm = async () => (await pmk.pg.query("select id, estado, cantidad, precio_lista, moneda_lista, publicado_en, publicado_por, origen_id, keko, precio_compra, fecha_compra, notas, numero_ltd "
      + "from public.compras where furni_id = $1 and estado = 'publicado' order by id", [alas.id])).rows;
    const enPm = (rows, id) => rows.find((x) => Number(x.id) === Number(id));
    const antesPm = await lotesPm();
    // El plan de la ventana (core/precio.js) con los lotes de la app.
    const planPm = async (precio, cantidad, precioNuevo, moneda = 'creditos') => {
      const g = prePm.gruposDePrecio((await negPm.listarCompras()).filter((l) => l.furni_id === alas.id && l.keko === 'zBodega'))
        .find((x) => Number(x.precio_lista) === precio && x.moneda_lista === moneda);
      return prePm.planCambioPrecio(g, cantidad, precioNuevo);
    };

    // A) Las 3 und a 360 pasan a 400: el lote A entero y despues el B.
    let planP = await planPm(360, 3, 400);
    let rPm = await negPm.cambiarPrecioFurni(alas.id, { keko: 'zBodega', precio_lista: 360, moneda_lista: 'creditos', precio: 400 });
    assert.deepEqual([rPm.cantidad, Number(rPm.precio_anterior), Number(rPm.precio_nuevo), rPm.lotes.map((x) => [x.lote_id, x.cantidad, x.dividido_de])],
      [3, 360, 400, [[lA, 2, null], [lB, 1, null]]]);
    assert.deepEqual(rPm.lotes.map((x) => x.lote_id), planP.tomas.map((t) => t.lote.id), 'el plan de la ventana toca los mismos lotes que la base');
    let ahoraPm = await lotesPm();
    assert.deepEqual([lA, lB, lC].map((id) => [Number(enPm(ahoraPm, id).precio_lista), enPm(ahoraPm, id).moneda_lista]), [[400, 'creditos'], [400, 'creditos'], [420, 'creditos']]);
    assert.deepEqual([lA, lB, lC].map((id) => String(enPm(ahoraPm, id).publicado_en)), [lA, lB, lC].map((id) => String(enPm(antesPm, id).publicado_en)), 'la fecha de publicacion no cambia');
    const vPm = (await negPm.listarCompras()).filter((l) => l.id === lA || l.id === lB);
    assert.equal(vPm.reduce((s, l) => s + Number(l.ganancia_cr), 0), planP.gananciaAhora, 'la ganancia esperada de la base es la del plan');

    // B) Una parte: 1 und a 380 (el keko escrito de otra forma). Se divide el mas antiguo (A).
    planP = await planPm(400, 1, 380);
    rPm = await negPm.cambiarPrecioFurni(alas.id, { keko: 'ZBODEGA', precio_lista: 400, precio: 380, cantidad: 1 });
    const nuevoPm = rPm.lotes[0].lote_id;
    assert.deepEqual([rPm.lotes.length, rPm.lotes[0].dividido_de, rPm.lotes[0].cantidad, planP.tomas.map((t) => [t.lote.id, t.toma, t.divide])], [1, lA, 1, [[lA, 1, true]]]);
    ahoraPm = await lotesPm();
    const nPm = enPm(ahoraPm, nuevoPm), aPm = enPm(ahoraPm, lA);
    assert.deepEqual([aPm.cantidad, Number(aPm.precio_lista), nPm.cantidad, Number(nPm.precio_lista), nPm.moneda_lista, Number(nPm.origen_id), nPm.keko, nPm.publicado_por,
      String(nPm.publicado_en), Number(nPm.precio_compra), String(nPm.fecha_compra), nPm.estado],
      [1, 400, 1, 380, 'creditos', lA, 'zBodega', 'manual', String(aPm.publicado_en), 260, String(aPm.fecha_compra), 'publicado'],
      'el lote se queda con el resto a su precio y la parte va a un lote nuevo con el mismo keko, fecha de publicacion, quien lo publico y costo');

    // C) Un solo lote (Inventario › Publicado): 1 de las 2 und del lote C. Si el precio que viste cambio, no toca nada.
    rPm = await negPm.cambiarPrecioLote(lC, { precio: 450, cantidad: 1 });
    assert.deepEqual([rPm.lotes.length, rPm.lotes[0].dividido_de, enPm(await lotesPm(), lC).cantidad], [1, lC, 1]);
    // Un lote dentro de un grupo con mas lotes al mismo precio: solo ese (el B, aunque el A es mas antiguo).
    rPm = await negPm.cambiarPrecioLote(lB, { precio: 390 });
    ahoraPm = await lotesPm();
    assert.deepEqual([rPm.lotes.map((x) => [x.lote_id, x.cantidad]), Number(enPm(ahoraPm, lB).precio_lista), Number(enPm(ahoraPm, lA).precio_lista)], [[[lB, 1]], 390, 400],
      'desde un lote, solo ese lote');
    const errPm = (p) => p.then(() => null, (e) => e);
    let e1 = await errPm(negPm.cambiarPrecioLote(lC, { precio: 500, precio_lista: 999 }));
    assert.deepEqual([e1.code, /Ya no hay unidades de ese furni publicadas a 999 c en zBodega/.test(e1.message), Number(enPm(await lotesPm(), lC).precio_lista)], [409, true, 420],
      'si el precio cambio mientras tanto, avisa y no toca otro');

    // D) Errores: el mismo precio, mas unidades de las que hay, un precio no entero, sin keko y lo que no esta publicado.
    e1 = await errPm(negPm.cambiarPrecioFurni(alas.id, { keko: 'zBodega', precio_lista: 420, precio: 420 }));
    assert.deepEqual([e1.code, /Es el mismo precio/.test(e1.message)], [400, true]);
    e1 = await errPm(negPm.cambiarPrecioFurni(alas.id, { keko: 'zBodega', precio_lista: 420, precio: 410, cantidad: 2 }));
    assert.deepEqual([e1.code, /Solo hay 1 unidad\(es\) publicadas a 420 c en zBodega/.test(e1.message)], [400, true]);
    e1 = await errPm(negPm.cambiarPrecioFurni(alas.id, { keko: 'zBodega', precio_lista: 420, precio: 410.5 }));
    assert.deepEqual([e1.code, /entero/.test(e1.message)], [400, true], 'el servidor pide un entero');
    const rpcPm = (args) => pmk.rpc('cambiar_precio_lista', { p_furni_id: alas.id, p_keko: 'zBodega', p_precio_lista: 420, p_moneda_lista: 'creditos', p_precio_nuevo: 410, ...args });
    assert.match((await rpcPm({ p_precio_nuevo: 410.5 })).error.message, /entero de créditos mayor que 0/, 'la base tambien');
    assert.match((await rpcPm({ p_precio_nuevo: 0 })).error.message, /entero de créditos mayor que 0/);
    assert.match((await rpcPm({ p_moneda_lista: 'dolares' })).error.message, /creditos o lingos/);
    assert.match((await rpcPm({ p_keko: '  ' })).error.message, /Elige el keko/);
    assert.match((await rpcPm({ p_cantidad: 0 })).error.message, /mayor o igual a 1/);
    const cS = await negPm.crearCompra({ furni_id: alas.id, cantidad: 1, precio_compra: 100 });
    await negPm.publicarLote(cS.id, { precio_lista: 150 });
    e1 = await errPm(negPm.cambiarPrecioLote(cS.id, { precio: 160 }));
    assert.deepEqual([e1.code, /sin keko no cambia de precio/.test(e1.message)], [409, true], 'lo sin keko, nunca');
    e1 = await errPm(negPm.cambiarPrecioFurni(alas.id, { sin_keko: true, precio_lista: 150, precio: 160 }));
    assert.deepEqual([e1.code, /sin keko no cambia de precio/.test(e1.message)], [400, true]);
    const cM = await negPm.crearCompra({ furni_id: alas.id, cantidad: 1, precio_compra: 100, keko: 'zBodega' });
    e1 = await errPm(negPm.cambiarPrecioLote(cM.id, { precio: 160 }));
    assert.deepEqual([e1.code, /no está publicado/.test(e1.message)], [409, true], 'lo que esta en mano no tiene precio');

    // E) En un keko con Sniper, nunca: tampoco lo que publicaste tu ahi, ni escrito de otra forma.
    const lU = await publicarPm(1, 100, 150, 1, 'Sol_Demo');
    for (const k of ['Sol_Demo', 'sol_demo']) {
      e1 = await errPm(negPm.cambiarPrecioFurni(alas.id, { keko: k, precio_lista: 150, precio: 160 }));
      assert.deepEqual([e1.code, /el precio lo controla el Sniper/.test(e1.message)], [409, true], k);
    }
    e1 = await errPm(negPm.cambiarPrecioLote(lU, { precio: 160 }));
    assert.deepEqual([e1.code, Number(enPm(await lotesPm(), lU).precio_lista)], [409, 150]);
    const vistosPm = await negPm.listarCompras();
    assert.deepEqual([prePm.precioEditable(vistosPm.find((l) => l.id === lU), snPm), prePm.precioEditable(vistosPm.find((l) => l.id === lA), snPm),
      prePm.precioEditable(vistosPm.find((l) => l.id === cS.id), snPm)], [false, true, false], 'la interfaz ofrece el lapiz justo donde la base deja');

    // F) Un precio en lingos (del Excel): «9 L» no es «9 cr» y pasa a creditos. Un LTD conserva su numero.
    const lL = await publicarPm(2, 300, 450, 30);
    await pmk.pg.query("update public.compras set precio_lista = 9, moneda_lista = 'lingos' where id = $1", [lL]);
    e1 = await errPm(negPm.cambiarPrecioFurni(alas.id, { keko: 'zBodega', precio_lista: 9, precio: 10 }));
    assert.deepEqual([e1.code, /a 9 c en zBodega/.test(e1.message)], [409, true], 'las unidades a 9 cr no tocan las que estan a 9 L');
    planP = await planPm(9, 2, 9, 'lingos');
    assert.deepEqual([planP.valido, planP.antes.comision], [true, 0]);
    rPm = await negPm.cambiarPrecioFurni(alas.id, { keko: 'zBodega', precio_lista: 9, moneda_lista: 'lingos', precio: 9 });
    assert.deepEqual([rPm.cantidad, enPm(await lotesPm(), lL).moneda_lista, Number(enPm(await lotesPm(), lL).precio_lista)], [2, 'creditos', 9]);
    const cT = await negPm.crearCompra({ furni_id: alas.id, cantidad: 1, precio_compra: 900, keko: 'zBodega' });
    await negPm.asignarLtd(cT.id, 12);
    await negPm.publicarLote(cT.id, { precio_lista: 1900 });
    rPm = await negPm.cambiarPrecioLote(cT.id, { precio: 2100 });
    const tPm = enPm(await lotesPm(), cT.id);
    assert.deepEqual([rPm.lotes[0].lote_id, tPm.numero_ltd, Number(tPm.precio_lista)], [cT.id, 12, 2100]);

    // La clave anon no la usa y otro usuario no toca lo tuyo.
    assert.ok((await pmk.comoAnon().rpc('cambiar_precio_lista', { p_furni_id: alas.id, p_keko: 'zBodega', p_precio_lista: 420, p_moneda_lista: 'creditos', p_precio_nuevo: 410 })).error, 'la clave anon no la usa');
    assert.ok((await pmk.comoAnon().rpc('es_keko_manual', { p_keko: 'zBodega' })).error, 'ni es_keko_manual');
    await pmk.crearUsuario('pm2@prueba.local', 'clave-pm2');
    await pmk.auth.signInWithPassword({ email: 'pm2@prueba.local', password: 'clave-pm2' });
    assert.match((await rpcPm({})).error.message, /Ese furni no existe/, 'otro usuario no toca lo tuyo');
    assert.equal(await esManualPm('Sol_Demo'), true, 'para otro usuario, Sol_Demo no es de ningun Sniper suyo');
    await pmk.cerrar();
    ok('el precio de lo publicado en un keko manual (migracion 22): las unidades a un precio y moneda o un solo lote, de lo publicado hace mas tiempo a lo mas nuevo (el plan de la ventana es el de la base); una parte divide el lote y la nueva conserva keko, fecha de publicacion, quien lo publico y costo; la fecha no cambia y la ganancia se recalcula; en un keko con Sniper o sin keko, nunca; avisa si el precio cambio mientras tanto; lingos a creditos; un LTD conserva su numero; ni anon ni otro usuario');

    // Sin la migracion 22 (una base con la 21): la app pide la migracion; con ella (dos veces), cambia.
    const p21 = await crearClienteLocal({ omitir: ['20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await p21.crearUsuario('p21@prueba.local', 'clave-p21');
    await p21.auth.signInWithPassword({ email: 'p21@prueba.local', password: 'clave-p21' });
    const conexP21 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: p21 });
    await conexP21.iniciar();
    const negP21 = crearServicioNegocio({ conexion: conexP21, furnidata });
    await negP21.crearKeko('zBodega');
    const alas21 = await negP21.crearFurni({ nombre: 'Alas Brillantes' });
    const c21 = await negP21.crearCompra({ furni_id: alas21.id, cantidad: 1, precio_compra: 100, keko: 'zBodega' });
    await negP21.publicarLote(c21.id, { precio_lista: 150 });
    const est21 = await crearServicioInstalacion().comprobar(p21.comoAnon());
    assert.deepEqual([est21.completa, est21.siguiente], [false, '20261018000000_precio_kekos_manuales.sql'], 'el asistente ve que falta la 22');
    for (const intento of [negP21.cambiarPrecioLote(c21.id, { precio: 160 }), negP21.cambiarPrecioFurni(alas21.id, { keko: 'zBodega', precio_lista: 150, precio: 160 })]) {
      const e = await intento.then(() => null, (x) => x);
      assert.deepEqual([e && e.code, e && /20261018000000_precio_kekos_manuales/.test(e.message)], [428, true], 'pide la migracion 22');
    }
    const mig22 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261018000000_precio_kekos_manuales.sql'), 'utf8');
    await p21.pg.exec(mig22);
    await p21.pg.exec(mig22);
    assert.equal((await crearServicioInstalacion().comprobar(p21.comoAnon())).siguiente, '20261019000000_publicar_lo_caducado.sql', 'el asistente ya ve la 22');
    assert.equal((await negP21.cambiarPrecioLote(c21.id, { precio: 160 })).cantidad, 1, 'con la migracion, cambia');
    await p21.cerrar();
    const p20 = await crearClienteLocal({ omitir: ['20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await assert.rejects(p20.pg.exec(mig22), /Falta ejecutar antes 20261017000000_regreso_mercadillo\.sql/, 'sin la 21 no entra');
    await p20.cerrar();
    ok('el precio en un keko manual sin la migracion 22 (base con la 21): la app pide la 22 y el asistente la ve; la migracion entra dos veces y despues cambia; sin la 21 no entra');

    // ── Publicar sin carrera con la foto del inventario (migracion 20261019000000, v2.1.1) ──
    // Reporte del Sniper (Fase 27.86, 04-12-2026), con los datos reales: el Sofa (4363) de -DemoNoche
    // caduco el 26-11 y el Sniper lo republico 23 s despues, antes de la foto, y la base lo rechazaba;
    // el Reloj (12800) de Demo4.8, la misma carrera (28 s despues), se vendio al rato; y
    // el 04-12 entro el reintento del evento del 26-11 sobre un sofa que estaba en la mano.
    const pc = await crearClienteLocal();
    await pc.crearUsuario('pc@prueba.local', 'clave-pc');
    await pc.auth.signInWithPassword({ email: 'pc@prueba.local', password: 'clave-pc' });
    const conexPc = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: pc });
    await conexPc.iniciar();
    const negPc = crearServicioNegocio({ conexion: conexPc, furnidata });
    const anonPc = pc.comoAnon();
    const tkK2 = await negPc.crearToken('Sniper-demo2');
    const tkK3 = await negPc.crearToken('Sniper-demo3');
    const tkSinFotoPc = await negPc.crearToken('Sniper sin foto');
    const fotoPc = async (keko, inventario, token) => {
      const r = await anonPc.rpc('auditar_inventario', { token_sniper: token, keko, hotel: 'es', inventario });
      assert.equal(r.error, null);
      return r.data;
    };
    const evPc = async (eventos, token = tkK2.token) => {
      const r = await anonPc.rpc('registrar_eventos_sniper', { token_sniper: token, eventos });
      assert.equal(r.error, null);
      return r.data;
    };
    const sqlPc = async (q, p = []) => (await pc.pg.query(q, p)).rows;
    const lotesPc = (sprite) => sqlPc('select c.id, c.estado, c.cantidad, c.keko, c.numero_ltd, c.publicado_por, c.publicado_en, c.precio_lista, c.moneda_lista, '
      + 'c.origen_id, c.precio_compra, c.notas from public.compras c join public.furnis f on f.id = c.furni_id where f.sprite_id = $1 order by c.id', [sprite]);
    const isoPc = (ms) => new Date(ms).toISOString();
    const msPc = (x) => (x === null ? null : new Date(x).getTime());
    const fecharPc = (id, ms) => sqlPc('update public.compras set publicado_en = $2 where id = $1', [id, isoPc(ms)]);
    const ahoraPc = Date.now();
    const H168Pc = 168 * H;
    const DIA_PC = 24 * H;
    // Comprado por el Sniper y publicado en su keko, con la fecha de publicacion que pide la prueba.
    const publicadoPc = async (id, sprite, cantidad, lista, fecha, token = tkK2.token, extra = {}) => {
      const c = await evPc([compraVs(id + '_c', sprite, cantidad, 409, extra)], token);
      const p = await evPc([publicarVs(id + '_p', sprite, cantidad, lista, ahoraPc - 120000)], token);
      for (const l of p.eventos[0].lotes) await fecharPc(l.lote_id, fecha);
      return { furni: c.eventos[0].furni_id, lotes: p.eventos[0].lotes.map((l) => l.lote_id) };
    };
    await fotoPc('-DemoNoche', [], tkK2.token);
    await fotoPc('Demo4.8', [], tkK3.token);

    // 1) El Sofa: la oferta del 19-11 caduco y el Sniper lo republico 23 s despues, antes de la foto. Llegando
    //    en su momento (enSuMomento: las fotos de entonces eran anteriores), reutiliza el lote de la oferta caducada.
    const P1Pc = ahoraPc - 16 * DIA_PC;
    const R1Pc = P1Pc + H168Pc + 23000;
    const sofa = await publicadoPc('pc_sofa', 4363, 1, 457, P1Pc);
    const pubSofa = publicarVs('pub_1000000001_4363_a', 4363, 1, 424, R1Pc);
    let rPc = await enSuMomento(pc.pg, [pubSofa], () => evPc([pubSofa]));
    assert.deepEqual([rPc.procesados, rPc.errores], [1, []], 'ya no se rechaza');
    const reSofa = rPc.eventos[0];
    assert.deepEqual([reSofa.cantidad, reSofa.faltante, reSofa.lotes.length, reSofa.reciclados.length, reSofa.ignorada], [1, 0, 1, 1, undefined]);
    assert.deepEqual([reSofa.reciclados[0].lote_id, reSofa.reciclados[0].dividido, reSofa.reciclados[0].reciclado, reSofa.reciclados[0].precio_anterior,
      reSofa.reciclados[0].moneda_anterior, msPc(reSofa.reciclados[0].publicado_en_anterior), reSofa.reciclados[0].publicado_por_anterior],
    [sofa.lotes[0], false, true, 457, 'creditos', P1Pc, 'sniper'], 'reutiliza el lote de la oferta caducada y dice lo que tenia');
    assert.deepEqual((await lotesPc(4363)).map((l) => [l.id, l.estado, l.cantidad, l.keko, l.precio_lista, msPc(l.publicado_en), l.publicado_por]),
      [[sofa.lotes[0], 'publicado', 1, '-DemoNoche', 424, R1Pc, 'sniper']], 'el mismo lote, con la hora de Habbo y el precio de la oferta nueva; no nace otro');
    // 03-12: esa oferta caduco y la foto de 41 s despues lo devuelve a Comprado.
    let fPc = await fotoPc('-DemoNoche', [{ sprite_id: 4363, cantidad: 1 }], tkK2.token);
    assert.deepEqual([fPc.regresos.length, fPc.regresos[0].lotes[0].precio_lista, (await lotesPc(4363))[0].estado], [1, 424, 'comprado']);
    // 04-12: el reintento del evento del 26-11 (en la realidad lo habian rechazado y el Sniper lo guardo). Su oferta ya
    // caduco y despues llego una foto de -DemoNoche: no se toca nada y sale de la cola sin error.
    rPc = await evPc([{ ...pubSofa, id_externo: 'pub_1000000001_4363_reintento' }]);
    const igSofa = rPc.eventos[0];
    assert.deepEqual([rPc.procesados, rPc.errores, igSofa.ignorada, igSofa.causa, igSofa.cantidad, igSofa.lotes, igSofa.reciclados, igSofa.ventas_asignadas],
      [1, [], true, 'caducada', 0, [], [], 0]);
    assert.match(igSofa.motivo, /caduco el .* y despues llego el inventario de -DemoNoche/);
    assert.deepEqual((await lotesPc(4363)).map((l) => [l.id, l.estado, l.cantidad, l.publicado_en]), [[sofa.lotes[0], 'comprado', 1, null]], 'el sofa sigue en la mano');
    assert.equal((await sqlPc("select resultado from public.eventos_sniper where id_externo = 'pub_1000000001_4363_reintento'"))[0].resultado.ignorada, true,
      'queda en la bitacora como ignorada');

    // 2) El Reloj: la oferta del 24-11 caduco el 01-12 y se republico 28 s despues, antes de la foto (la misma carrera);
    //    se republico a 11 cr y se vendio 38 min despues. Su reintento ya no tiene nada que publicar.
    const R2Pc = ahoraPc - 3 * DIA_PC - 40 * 60000;
    const relojPc = await publicadoPc('pc_reloj', 12800, 1, 103, ahoraPc - 10.5 * DIA_PC, tkK3.token);
    rPc = await evPc([publicarVs('pub_1000000002_12800_rep', 12800, 1, 11, R2Pc)], tkK3.token);
    assert.deepEqual([rPc.errores, rPc.eventos[0].reciclados.map((x) => [x.lote_id, x.precio_anterior])], [[], [[relojPc.lotes[0], 103]]]);
    rPc = await evPc([ventaVs('ven_100000003', 12800, 11, ahoraPc - 3 * DIA_PC - 2 * 60000, { keko: 'Demo4.8' })], tkK3.token);
    assert.deepEqual([rPc.eventos[0].por_asignar, rPc.eventos[0].lote_id, rPc.eventos[0].mismo_precio, rPc.eventos[0].neto], [false, relojPc.lotes[0], true, 10],
      'la venta casa con el lote reutilizado, al mismo precio');
    rPc = await evPc([publicarVs('pub_1000000002_12800_reintento', 12800, 1, 11, R2Pc)], tkK3.token);
    assert.deepEqual(rPc.errores.map((x) => x.error), ['No hay stock disponible del sprite 12800 para publicar en el keko Demo4.8 ni sin keko.'],
      'vendido: su oferta aun no caduca, asi que es un rechazo');

    // 3) Nunca de otro keko: ni lo que Demo4.8 tiene en la mano ni lo que tiene caducado. Lo sin keko si, y pasa
    //    al keko del Sniper.
    const SPc3 = 996003;
    const furni3 = (await evPc([compraVs('pc_c3', SPc3, 2, 50)], tkK3.token)).eventos[0].furni_id;
    rPc = await evPc([publicarVs('pc_p3', SPc3, 1, 80, ahoraPc - 60000)]);
    assert.deepEqual(rPc.errores.map((x) => x.error), ['No hay stock disponible del sprite 996003 para publicar en el keko -DemoNoche ni sin keko. '
      + 'La app tiene en la mano en otros kekos: 2 en Demo4.8 (si se movió, resuélvelo en la Auditoría).']);
    assert.deepEqual((await lotesPc(SPc3)).map((l) => [l.estado, l.cantidad, l.keko]), [['comprado', 2, 'Demo4.8']]);
    const sk3 = await negPc.crearCompra({ furni_id: furni3, cantidad: 1, precio_compra: 40 });
    rPc = await evPc([publicarVs('pc_p3b', SPc3, 1, 80, ahoraPc - 60000)]);
    assert.deepEqual([rPc.errores, rPc.eventos[0].lotes.map((l) => l.lote_id), (await lotesPc(SPc3)).find((l) => l.id === sk3.id).keko], [[], [sk3.id], '-DemoNoche']);
    const SPc3b = 996013;
    await publicadoPc('pc_3b', SPc3b, 1, 50, ahoraPc - 9 * DIA_PC, tkK3.token);
    rPc = await evPc([publicarVs('pc_p3c', SPc3b, 1, 55, ahoraPc - 60000)]);
    assert.deepEqual(rPc.errores.map((x) => x.error), ['No hay stock disponible del sprite 996013 para publicar en el keko -DemoNoche ni sin keko.'],
      'lo caducado de otro keko tampoco');

    // 4) El orden: lo de su keko en la mano, despues lo caducado de su keko y despues lo sin keko. El keko no
    //    distingue mayusculas.
    const SPc4 = 996004;
    const cad4 = await publicadoPc('pc_4', SPc4, 1, 90, ahoraPc - 9 * DIA_PC);
    const sk4 = await negPc.crearCompra({ furni_id: cad4.furni, cantidad: 1, precio_compra: 40 });
    await evPc([compraVs('pc_c4b', SPc4, 1, 45)]);
    const mano4 = (await lotesPc(SPc4)).find((l) => l.estado === 'comprado' && l.keko === '-DemoNoche').id;
    await sqlPc("update public.compras set keko = '-demonoche' where id = $1", [mano4]);
    rPc = await evPc([publicarVs('pc_p4', SPc4, 3, 95, ahoraPc - 60000)]);
    assert.deepEqual(rPc.eventos[0].lotes.map((l) => [l.lote_id, l.reciclado === true]), [[mano4, false], [cad4.lotes[0], true], [sk4.id, false]]);
    assert.deepEqual((await lotesPc(SPc4)).map((l) => [l.estado, l.keko, l.precio_lista]),
      [['publicado', '-DemoNoche', 95], ['publicado', '-DemoNoche', 95], ['publicado', '-DemoNoche', 95]]);

    // 5) Una parte divide el lote: la parte es la oferta nueva (con su costo y sus notas) y el resto sigue con la
    //    vieja (la foto lo devolvera). Si faltan unidades, publica las que hay y dice cuantas faltan (como antes).
    const SPc5 = 996005;
    const P5Pc = ahoraPc - 8 * DIA_PC;
    const cad5 = await publicadoPc('pc_5', SPc5, 3, 70, P5Pc);
    await sqlPc("update public.compras set notas = 'nota del lote' where id = $1", [cad5.lotes[0]]);
    rPc = await evPc([publicarVs('pc_p5', SPc5, 2, 75, ahoraPc - 60000)]);
    const parte5 = rPc.eventos[0].reciclados[0];
    assert.deepEqual([parte5.dividido, parte5.origen_id, parte5.cantidad, parte5.precio_anterior], [true, cad5.lotes[0], 2, 70]);
    const l5 = await lotesPc(SPc5);
    const viejo5 = l5.find((l) => l.id === cad5.lotes[0]);
    const nuevo5 = l5.find((l) => l.id === parte5.lote_id);
    assert.deepEqual([viejo5.estado, viejo5.cantidad, viejo5.precio_lista, msPc(viejo5.publicado_en)], ['publicado', 1, 70, P5Pc]);
    assert.deepEqual([nuevo5.estado, nuevo5.cantidad, nuevo5.precio_lista, msPc(nuevo5.publicado_en), nuevo5.keko, nuevo5.origen_id, nuevo5.precio_compra, nuevo5.notas, nuevo5.publicado_por],
      ['publicado', 2, 75, ahoraPc - 60000, '-DemoNoche', cad5.lotes[0], 409, 'nota del lote', 'sniper']);
    rPc = await evPc([publicarVs('pc_p5b', SPc5, 2, 75, ahoraPc - 30000)]);
    assert.deepEqual([rPc.errores, rPc.eventos[0].cantidad, rPc.eventos[0].faltante, rPc.eventos[0].reciclados.map((x) => [x.lote_id, x.dividido])],
      [[], 1, 1, [[cad5.lotes[0], false]]], 'lo vigente (la oferta de hace un momento) no se toca');

    // 6) Lo del Sniper antes que lo tuyo, lo mas antiguo antes y un LTD al final; lo vigente, nunca. Lo reutilizado
    //    pasa a ser del Sniper, en creditos, y el LTD conserva su numero.
    const SPc6 = 996006;
    const a6 = await publicadoPc('pc_6a', SPc6, 1, 60, ahoraPc - 9 * DIA_PC);
    const b6 = await publicadoPc('pc_6b', SPc6, 1, 60, ahoraPc - 12 * DIA_PC);
    await sqlPc("update public.compras set precio_lista = 9, moneda_lista = 'lingos' where id = $1", [b6.lotes[0]]);
    const ltd6 = await publicadoPc('pc_6l', SPc6, 1, 60, ahoraPc - 15 * DIA_PC, tkK2.token, { numero_ltd: 45 });
    const man6 = await negPc.crearCompra({ furni_id: a6.furni, cantidad: 1, precio_compra: 30, keko: '-DemoNoche' });
    await negPc.publicarFurni(a6.furni, { cantidad: 1, precio_lista: 65, keko: '-DemoNoche' });
    assert.equal((await lotesPc(SPc6)).find((l) => l.id === man6.id).publicado_por, 'manual');
    await fecharPc(man6.id, ahoraPc - 20 * DIA_PC);
    await publicadoPc('pc_6v', SPc6, 1, 60, ahoraPc - 2 * DIA_PC);
    const orden6 = [];
    for (let i = 1; i <= 4; i++) {
      const r = await evPc([publicarVs('pc_p6_' + i, SPc6, 1, 66, ahoraPc - 60000)]);
      assert.deepEqual(r.errores, []);
      orden6.push([r.eventos[0].reciclados[0].lote_id, r.eventos[0].reciclados[0].moneda_anterior]);
    }
    assert.deepEqual(orden6, [[b6.lotes[0], 'lingos'], [a6.lotes[0], 'creditos'], [man6.id, 'creditos'], [ltd6.lotes[0], 'creditos']]);
    rPc = await evPc([publicarVs('pc_p6_5', SPc6, 1, 66, ahoraPc - 60000)]);
    assert.deepEqual(rPc.errores.map((x) => x.error), ['No hay stock disponible del sprite 996006 para publicar en el keko -DemoNoche ni sin keko.'], 'lo vigente no se toca');
    const l6 = await lotesPc(SPc6);
    assert.deepEqual([b6.lotes[0], man6.id, ltd6.lotes[0]].map((id) => { const l = l6.find((x) => x.id === id); return [l.publicado_por, l.moneda_lista, l.precio_lista, l.numero_ltd]; }),
      [['sniper', 'creditos', 66, null], ['sniper', 'creditos', 66, null], ['sniper', 'creditos', 66, 45]]);

    // 7) Caducada a la hora de Habbo de la publicacion nueva, con 2 min de margen (la oferta vieja se confirmo un
    //    poco despues de que Habbo la creara). Lo que caduco DESPUES de esa hora (un evento que llega tarde con su
    //    oferta aun viva) no se reutiliza.
    const R7Pc = ahoraPc - 60000;
    const casi7 = await publicadoPc('pc_7a', 996007, 1, 50, R7Pc - H168Pc + 60000);
    rPc = await evPc([publicarVs('pc_p7a', 996007, 1, 55, R7Pc)]);
    assert.deepEqual(rPc.eventos[0].reciclados.map((x) => x.lote_id), [casi7.lotes[0]], 'le faltaba 1 min: entra por el margen');
    await publicadoPc('pc_7b', 996017, 1, 50, R7Pc - H168Pc + 3 * 60000);
    rPc = await evPc([publicarVs('pc_p7b', 996017, 1, 55, R7Pc)]);
    assert.equal(rPc.errores.length, 1, 'le faltaban 3 min: seguia vigente');
    await publicadoPc('pc_7c', 996027, 1, 50, ahoraPc - 8 * DIA_PC);
    rPc = await evPc([publicarVs('pc_p7c', 996027, 1, 55, ahoraPc - 3 * DIA_PC)]);
    assert.equal(rPc.errores.length, 1, 'a la hora de esa publicacion la oferta vieja seguia viva');

    // 8) Un token que aun no aprendio su keko (nunca mando foto): como antes, lo sin keko primero y despues el de
    //    cualquier keko, sin reutilizar nada ni ignorar lo atrasado.
    const SPc8 = 996008;
    const furni8 = (await evPc([compraVs('pc_c8', SPc8, 1, 50)], tkK3.token)).eventos[0].furni_id;
    const demo8 = (await lotesPc(SPc8))[0].id;
    const sk8 = await negPc.crearCompra({ furni_id: furni8, cantidad: 1, precio_compra: 40 });
    rPc = await evPc([publicarVs('pc_p8', SPc8, 2, 60, ahoraPc - 9 * DIA_PC)], tkSinFotoPc.token);
    assert.deepEqual([rPc.errores, rPc.eventos[0].ignorada, rPc.eventos[0].lotes.map((l) => l.lote_id), rPc.eventos[0].reciclados], [[], undefined, [sk8.id, demo8], []]);
    assert.deepEqual((await lotesPc(SPc8)).map((l) => [l.id, l.estado, l.keko]), [[demo8, 'publicado', 'Demo4.8'], [sk8.id, 'publicado', null]]);

    // 9) Un corte largo: el Sniper vuelve con su cola (compra, publicar y venta de hace dias) y su ultima foto es de
    //    antes. La publicacion atrasada se registra como antes y la venta casa con su lote (las fotos recientes de
    //    otros kekos no cuentan).
    const tkCorte = await negPc.crearToken('Sniper corte');
    await fotoPc('Corte', [], tkCorte.token);
    await sqlPc("update public.inventario_habbo set recibido_en = now() - interval '20 days' where keko = 'Corte'");
    const SPc9 = 996009;
    rPc = await evPc([compraVs('pc_c9', SPc9, 1, 50, { fecha: isoPc(ahoraPc - 12 * DIA_PC) }), publicarVs('pc_p9', SPc9, 1, 80, ahoraPc - 10 * DIA_PC),
      ventaVs('pc_v9', SPc9, 80, ahoraPc - 9 * DIA_PC, { keko: 'Corte' })], tkCorte.token);
    assert.deepEqual([rPc.errores, rPc.eventos[1].ignorada, rPc.eventos[1].cantidad, rPc.eventos[2].por_asignar], [[], undefined, 1, false]);

    // 10) oferta_caducada_en: el borde exacto ya caduco; sin fecha, caducada; en otro momento. Cerrada a la clave anon.
    assert.deepEqual((await sqlPc("select public.oferta_caducada_en(now() - interval '168 hours', now()) as justo, "
      + "public.oferta_caducada_en(now() - interval '167 hours 59 minutes', now()) as antes, public.oferta_caducada_en(null, now()) as sin_fecha, "
      + "public.oferta_caducada_en(now() - interval '170 hours', now() - interval '3 hours') as en_otro_momento"))[0],
    { justo: true, antes: false, sin_fecha: true, en_otro_momento: false });
    assert.ok((await anonPc.rpc('oferta_caducada_en', { p_publicado_en: isoPc(ahoraPc), p_momento: isoPc(ahoraPc) })).error, 'la clave anon no la usa');
    await pc.cerrar();
    ok('publicar sin carrera (migracion 23): el Sofa del 26-11 reutiliza el lote de la oferta caducada (la misma fila, con la hora y el precio nuevos) y la foto siguiente lo devuelve; el reintento del 04-12 se ignora sin error; el Reloj se republica, la venta casa al mismo precio y su reintento ya no tiene stock; nunca de otro keko (el rechazo dice cuantas hay alli) y lo sin keko pasa al keko del Sniper; orden mano > caducado > sin keko; Sniper antes que lo tuyo, lo mas antiguo antes y el LTD al final; una parte divide el lote; margen de 2 min a la hora de Habbo; un token sin keko y un corte largo, como antes');

    // Sin la migracion 23 (una base con la 22): la carrera rechaza y publicar toma de otro keko, como antes; con ella
    // (dos veces), reutiliza y no cruza kekos. Sin la 22 no entra.
    const p22 = await crearClienteLocal({ omitir: ['20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await p22.crearUsuario('p22@prueba.local', 'clave-p22');
    await p22.auth.signInWithPassword({ email: 'p22@prueba.local', password: 'clave-p22' });
    const conexP22 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: p22 });
    await conexP22.iniciar();
    const negP22 = crearServicioNegocio({ conexion: conexP22, furnidata });
    const tkP22 = await negP22.crearToken('Sniper-demo2');
    const tkP22b = await negP22.crearToken('Sniper-demo3');
    const fotoP22 = async (keko, token) => assert.equal((await p22.comoAnon().rpc('auditar_inventario', { token_sniper: token, keko, hotel: 'es', inventario: [] })).error, null);
    await fotoP22('-DemoNoche', tkP22.token);
    await fotoP22('Demo4.8', tkP22b.token);
    const evP22 = async (eventos, token = tkP22.token) => (await p22.comoAnon().rpc('registrar_eventos_sniper', { token_sniper: token, eventos })).data;
    await evP22([compraVs('p22_c', 4363, 1, 409)]);
    const pubP22 = await evP22([publicarVs('p22_p', 4363, 1, 457, Date.now() - 60000)]);
    await p22.pg.query('update public.compras set publicado_en = $2 where id = $1', [pubP22.eventos[0].lotes[0].lote_id, new Date(Date.now() - 8 * 24 * H).toISOString()]);
    const est22 = await crearServicioInstalacion().comprobar(p22.comoAnon());
    assert.deepEqual([est22.completa, est22.siguiente], [false, '20261019000000_publicar_lo_caducado.sql'], 'el asistente ve que falta la 23');
    assert.deepEqual((await evP22([publicarVs('p22_r1', 4363, 1, 424, Date.now() - 30000)])).errores.map((x) => x.error),
      ['No hay stock disponible del sprite 4363 para publicar.'], 'sin la 23, la carrera');
    await evP22([compraVs('p22_c3', 996100, 1, 50)], tkP22b.token);
    let rP22 = await evP22([publicarVs('p22_p3', 996100, 1, 60, Date.now() - 30000)]);
    assert.deepEqual([rP22.errores, rP22.eventos[0].cantidad], [[], 1], 'sin la 23, toma lo de otro keko');
    const mig23 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261019000000_publicar_lo_caducado.sql'), 'utf8');
    await p22.pg.exec(mig23);
    await p22.pg.exec(mig23);
    assert.equal((await crearServicioInstalacion().comprobar(p22.comoAnon())).siguiente, '20261020000000_foto_mercadillo.sql', 'el asistente ya ve la 23');
    rP22 = await evP22([publicarVs('p22_r2', 4363, 1, 424, Date.now() - 30000)]);
    assert.deepEqual([rP22.errores, rP22.eventos[0].reciclados.length], [[], 1], 'con la migracion, reutiliza');
    await evP22([compraVs('p22_c4', 996100, 1, 50)], tkP22b.token);
    rP22 = await evP22([publicarVs('p22_p4', 996100, 1, 60, Date.now() - 30000)]);
    assert.equal(rP22.errores.length, 1, 'y ya no cruza kekos');
    await p22.cerrar();
    const p21b = await crearClienteLocal({ omitir: ['20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await assert.rejects(p21b.pg.exec(mig23), /Falta ejecutar antes 20261018000000_precio_kekos_manuales\.sql/, 'sin la 22 no entra');
    await p21b.cerrar();
    ok('publicar sin la migracion 23 (base con la 22): la carrera se rechaza y publicar toma lo de otro keko, como antes; el asistente ve que falta; la migracion entra dos veces y despues reutiliza y no cruza kekos; sin la 22 no entra');

    // ── La foto del Mercadillo, en observacion (migracion 20261020000000, v2.2.0 fase 1) ──
    // La Heladera Ocre (sprite 1634) de -DemoNoche, 21-12-2026: la foto del inventario la devolvio a
    // Comprado, se volvio a publicar y ese publicar nunca llego. La base compara lo que hay a la
    // venta en Habbo con la app y dice que corregiria; en esta fase NO cambia ningun lote: `merc`
    // lo comprueba en cada envio (todos los lotes y todos los eventos, antes y despues).
    const mk = await crearClienteLocal();
    await mk.crearUsuario('mk@prueba.local', 'clave-mk');
    await mk.auth.signInWithPassword({ email: 'mk@prueba.local', password: 'clave-mk' });
    const conexMk = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: mk });
    await conexMk.iniciar();
    const negMk = crearServicioNegocio({ conexion: conexMk, furnidata });
    const anonMk = mk.comoAnon();
    const tkMk = await negMk.crearToken('Sniper-demo2');
    const tkMk3 = await negMk.crearToken('Sniper-demo3');
    const sqlMk = async (q, p = []) => (await mk.pg.query(q, p)).rows;
    const llamarMk = (cuerpo) => anonMk.rpc('auditar_mercadillo', { token_sniper: tkMk.token, keko: '-DemoNoche', hotel: 'es', leida_en: Date.now(), ofertas: [], ...cuerpo });
    const estadoMk = async () => JSON.stringify(await sqlMk("select (select jsonb_agg(to_jsonb(c) order by c.id) from public.compras c) as lotes, "
      + "(select jsonb_agg(to_jsonb(e) order by e.id) from public.eventos_sniper e) as eventos, (select jsonb_agg(to_jsonb(f) order by f.id) from public.furnis f) as furnis"));
    const merc = async (ofertas, extra = {}) => {
      const antes = await estadoMk();
      const r = await llamarMk({ ofertas, ...extra });
      assert.equal(r.error, null, JSON.stringify(r.error));
      assert.equal(await estadoMk(), antes, 'la foto del Mercadillo no cambia ningun lote, evento ni furni');
      assert.deepEqual(r.data.cambios, [], 'en observacion, ningun cambio');
      if (r.data.guardada) {
        const s = r.data.resumen;
        assert.equal(s.cuadran + s.precio_distinto + s.sin_publicar + s.sin_registrar + s.dudosos + s.vencidas, ofertas.length - r.data.errores.length,
          'cada oferta cae en un solo sitio');
      }
      return r.data;
    };
    const fotoMk = async (inventario, keko = '-DemoNoche', token = tkMk.token) => {
      const r = await anonMk.rpc('auditar_inventario', { token_sniper: token, keko, hotel: 'es', inventario });
      assert.equal(r.error, null);
      return r.data;
    };
    const evMk = async (eventos, token = tkMk.token) => {
      const r = (await anonMk.rpc('registrar_eventos_sniper', { token_sniper: token, eventos })).data;
      assert.deepEqual(r.errores, []);
      return r;
    };
    const filasMk = async (sprite, keko = '-DemoNoche') => {
      const r = await mk.rpc('auditoria_mercadillo', { p_keko: keko });
      assert.equal(r.error, null);
      return r.data.furnis.filter((f) => f.sprite_id === sprite);
    };
    const H168Mk = 168 * H;
    let ofertaMk = 1000;
    // Una oferta de Habbo publicada en `ms` (caduca 168 h despues; el plazo de Habbo viene en minutos enteros).
    const ofe = (sprite, precio, ms, extra = {}) => ({ offer_id: ++ofertaMk, sprite_id: sprite, tipo: 'suelo', precio_lista: precio,
      caduca_en: Math.floor(ms / 60000) * 60000 + H168Mk, numero_ltd: null, ...extra });
    const fecharMk = (sprite, ms) => sqlMk("update public.compras c set publicado_en = $2 from public.furnis f where f.id = c.furni_id and f.sprite_id = $1 and c.estado = 'publicado'", [sprite, new Date(ms).toISOString()]);
    // El trigger pone actualizado_en = now(): para que un lote no cuente como «movido» despues de las fotos.
    const quietoMk = async () => {
      await sqlMk('alter table public.compras disable trigger user');
      await sqlMk("update public.compras set actualizado_en = now() - interval '2 hours'");
      await sqlMk('alter table public.compras enable trigger user');
      await sqlMk("update public.eventos_sniper set recibido_en = now() - interval '2 hours'");
    };
    const casosMk = (filas) => filas.map((f) => [f.caso, f.unidades, f.automatico, f.freno]);

    // 1) Lo que no se guarda: sin inventario, de otro keko o mas vieja que la guardada (200 con su causa); y los errores.
    assert.deepEqual((({ guardada, causa, resumen }) => [guardada, causa, resumen])(await merc([])), [false, 'sin_inventario', null]);
    await fotoMk([]);
    await fotoMk([], 'Demo4.8', tkMk3.token);
    assert.deepEqual((({ guardada, causa }) => [guardada, causa])(await merc([], { keko: 'Demo4.8' })), [false, 'otro_keko'], 'el keko es el del token');
    assert.equal((await merc([], { keko: '-demonoche' })).guardada, true, 'el keko no distingue mayusculas');
    assert.deepEqual((await sqlMk('select keko from public.mercadillo_habbo')).map((x) => x.keko), ['-DemoNoche'], 'se guarda con el nombre del token');
    assert.deepEqual((({ guardada, causa }) => [guardada, causa])(await merc([], { leida_en: Date.now() - H })), [false, 'atrasada']);
    for (const [mal, codigo, patron] of [[{ token_sniper: 'hbi_no' }, 'PT401', /Token/], [{ hotel: 'com' }, 'PT400', /Habbo\.es/], [{ keko: ' ' }, 'PT400', /keko/],
      [{ leida_en: null }, 'PT400', /leida_en/], [{ leida_en: 1797890100 }, 'PT400', /milisegundos/], [{ ofertas: {} }, 'PT400', /lista/], [{ ofertas: null }, 'PT400', /lista/]]) {
      const r = await llamarMk(mal);
      assert.equal(r.error && r.error.code, codigo, JSON.stringify(mal));
      assert.match(r.error.message, patron);
    }

    // 2) La Heladera: publicada a 86, caduca, la foto la devuelve y se vuelve a publicar sin que llegue el evento.
    const HEL = 1634;
    await evMk([compraVs('mk_hel_c', HEL, 1, 70), publicarVs('mk_hel_p', HEL, 1, 86, Date.now() - 60000)]);
    await fecharMk(HEL, Date.now() - H168Mk - 41000);
    assert.equal((await fotoMk([{ sprite_id: HEL, cantidad: 1 }])).regresos.length, 1, 'la foto la devuelve a Comprado');
    const loteHel = (await sqlMk("select c.id from public.compras c join public.furnis f on f.id = c.furni_id where f.sprite_id = $1", [HEL]))[0].id;
    const republicada = Date.now() - 20 * 60000;
    const ofHel = ofe(HEL, 89, republicada);
    await quietoMk();
    await fotoMk([]);
    let rMk = await merc([ofHel]);
    assert.deepEqual([rMk.guardada, rMk.recibidas, rMk.errores, rMk.resumen.sin_publicar, rMk.resumen.automaticas], [true, 1, [], 1, 1]);
    let fHel = (await filasMk(HEL))[0];
    assert.deepEqual([fHel.caso, fHel.automatico, fHel.freno, fHel.habbo, fHel.app], ['sin_publicar', true, null, { mano: 0, venta: 1 }, { mano: 1, venta: 0 }]);
    assert.deepEqual(fHel.correccion.map((c) => [c.lote_id, c.cantidad, c.precio, new Date(c.publicado_en).getTime()]),
      [[loteHel, 1, 89, Math.floor(republicada / 60000) * 60000]], 'publicaria ese lote, a su precio y con la hora de Habbo (el plazo menos 168 h)');
    const difHel = async () => sqlMk('select caso, unidades, automatico, veces, habria_corregido_en is not null as corregiria, correccion, resuelta_en is not null as resuelta '
      + 'from public.mercadillo_diferencias where sprite_id = $1 order by id', [HEL]);
    let dHel = await difHel();
    assert.deepEqual(dHel.map((d) => [d.caso, d.veces, d.corregiria, d.resuelta, d.correccion[0].lote_id]), [['sin_publicar', 1, true, false, loteHel]]);
    // La misma lectura otra vez no cuenta; una nueva, si. Una lectura de ANTES de un movimiento no corrige nada.
    const misma = Date.now();
    await merc([ofHel], { leida_en: misma });
    await merc([ofHel], { leida_en: misma });
    assert.equal((await difHel())[0].veces, 2, 'reenviar la misma lectura no cuenta dos veces');
    await merc([ofHel]);
    assert.equal((await difHel())[0].veces, 3);
    await merc([{ ...ofHel, precio_lista: 91 }]);
    dHel = await difHel();
    assert.deepEqual([dHel.length, dHel[0].correccion[0].precio, (await filasMk(HEL))[0].correccion[0].precio], [1, 89, 91], 'la bitacora guarda la PRIMERA correccion');
    await sqlMk("update public.compras set notas = 'movido' where id = $1", [loteHel]);
    fHel = (await filasMk(HEL))[0];
    assert.deepEqual([fHel.caso, fHel.automatico, fHel.freno], ['sin_publicar', false, 'evento_posterior'], 'el lote cambio despues de las fotos');
    await merc([ofHel]);
    assert.equal((await filasMk(HEL))[0].freno, 'evento_posterior', 'no basta la del Mercadillo: la del inventario sigue siendo de antes');
    await fotoMk([]);
    assert.equal((await filasMk(HEL))[0].automatico, true, 'con las dos nuevas, si');
    await sqlMk("update public.compras set notas = null where id = $1", [loteHel]);
    await fotoMk([]);
    assert.equal((await filasMk(HEL))[0].freno, 'evento_posterior', 'ni la del inventario sola: la lectura del Mercadillo es de antes');
    // Un evento del Sniper tambien frena, aunque el lote no haya cambiado.
    await quietoMk();
    await fotoMk([]);
    await merc([ofHel]);
    assert.equal((await filasMk(HEL))[0].automatico, true);
    await sqlMk("insert into public.eventos_sniper (propietario, token_id, id_externo, tipo_evento, sprite_id, cantidad, datos) "
      + "select propietario, id, 'mk_otro_keko', 'recuperar', $1, 1, '{\"keko\": \"Demo4.8\"}'::jsonb from public.tokens_sniper where nombre = 'Sniper-demo3'", [HEL]);
    assert.equal((await filasMk(HEL))[0].automatico, true, 'uno de otro keko no frena');
    await sqlMk("update public.eventos_sniper set datos = '{\"keko\": \"-demonoche\"}'::jsonb where id_externo = 'mk_otro_keko'");
    assert.equal((await filasMk(HEL))[0].freno, 'evento_posterior', 'uno de este keko si');
    await sqlMk("delete from public.eventos_sniper where id_externo = 'mk_otro_keko'");
    // Al final llega el publicar (o lo publicas a mano): cuadra y la diferencia se cierra.
    await evMk([publicarVs('mk_hel_p2', HEL, 1, 89, republicada + 30000)]);
    await quietoMk();
    await fotoMk([]);
    rMk = await merc([ofHel]);
    assert.deepEqual([rMk.resumen.cuadran, rMk.resumen.sin_publicar, await filasMk(HEL)], [1, 0, []], 'a 30 s de la hora de Habbo: cuadra');
    dHel = await difHel();
    assert.deepEqual(dHel.map((d) => [d.caso, d.corregiria, d.resuelta]), [['sin_publicar', true, true]], 'queda en la bitacora, resuelta');
    // Publicada a mano (como hizo el dueño): mismo precio, otra hora.
    await fecharMk(HEL, republicada + 6 * 60000);
    await quietoMk();
    await merc([ofHel]);
    fHel = (await filasMk(HEL))[0];
    assert.deepEqual([fHel.caso, fHel.automatico, fHel.correccion.map((c) => [c.que, c.precio, c.precio_antes])], ['precio_distinto', true, [['hora', 89, 89]]], 'a mas de 5 min: corrige la hora');

    // 3) La suma manda. Una venta en camino, una compra sin llegar o una foto atrasada: no se toca.
    const V3 = 995003;
    await evMk([compraVs('mk_3c', V3, 3, 50), publicarVs('mk_3p', V3, 2, 80, Date.now() - H)]);
    await quietoMk();
    await fotoMk([{ sprite_id: V3, cantidad: 1 }]);
    await merc([ofHel, ofe(V3, 80, Date.now() - H)]);
    assert.deepEqual(casosMk(await filasMk(V3)), [['sin_oferta', 1, false, 'solo_aviso']], 'se vendio una y la venta viene en camino');
    await fotoMk([]);
    await merc([ofHel, ofe(V3, 80, Date.now() - H), ofe(V3, 80, Date.now() - H), ofe(V3, 85, Date.now() - 600000), ofe(V3, 86, Date.now() - 300000)]);
    const f3 = await filasMk(V3);
    assert.deepEqual(casosMk(f3), [['sin_publicar', 1, false, 'no_cuadra'], ['sin_registrar', 1, false, 'solo_aviso']], 'dos de mas a la venta y una de menos en la mano');
    assert.deepEqual([f3[0].ofertas.map((o) => o.precio), f3[1].ofertas.map((o) => o.precio)], [[86], [85]], 'la que falto publicar es la mas nueva');
    await merc([ofHel, ofe(V3, 80, Date.now() - H), ofe(V3, 90, Date.now() - H)]);
    assert.deepEqual(casosMk(await filasMk(V3)), [['precio_distinto', 1, false, 'no_cuadra']], 'falta una en la mano: ni el precio se corrige');

    // 4) Volvio a la mano con la oferta vigente (nunca solo) y lo que nadie registro (dice si hay sin keko).
    const V4 = 995004;
    const furni4 = (await evMk([compraVs('mk_4c', V4, 2, 50), publicarVs('mk_4p', V4, 2, 80, Date.now() - H)])).eventos[0].furni_id;
    await quietoMk();
    await fotoMk([{ sprite_id: V4, cantidad: 1 }, { sprite_id: V3, cantidad: 1 }]);
    await merc([ofe(V4, 80, Date.now() - H)]);
    let f4 = (await filasMk(V4))[0];
    assert.deepEqual([casosMk([f4])[0], f4.lotes.map((l) => l.cantidad), f4.caducadas], [['volvieron', 1, false, 'solo_aviso'], [1], 0]);
    await fecharMk(V4, Date.now() - H168Mk - H);
    await merc([]);
    assert.deepEqual((await filasMk(V4)).map((f) => [f.caso, f.unidades, f.caducadas]), [['volvieron', 1, 1], ['sin_oferta', 1, 1]], 'con la oferta caducada lo dice');
    await fecharMk(V4, Date.now() - H);
    await negMk.crearCompra({ furni_id: furni4, cantidad: 3, precio_compra: 40 });
    await merc([ofe(V4, 80, Date.now() - H), ofe(V4, 80, Date.now() - H), ofe(V4, 95, Date.now() - 60000), ofe(995999, 10, Date.now() - H)]);
    f4 = (await filasMk(V4))[0];
    assert.deepEqual([casosMk([f4])[0], f4.sin_keko, f4.ofertas.map((o) => o.precio)], [['sin_registrar', 1, false, 'solo_aviso'], 3, [95]]);
    const f999 = (await filasMk(995999))[0];
    assert.deepEqual([f999.caso, f999.furni_id, f999.nombre], ['sin_registrar', null, null], 'un furni que la app no conoce');

    // 5) El mismo furni a varios precios: casa por precio y hora, despues por precio y lo demas por orden. Un lote en
    //    lingos o sin fecha se corrige; una parte de un lote, tambien.
    const V5 = 995005;
    const T5 = Date.now() - 50 * H;
    await evMk([compraVs('mk_5c', V5, 7, 50), publicarVs('mk_5a', V5, 3, 100, T5), publicarVs('mk_5b', V5, 2, 90, T5 + H), publicarVs('mk_5d', V5, 1, 100, T5 + 2 * H), publicarVs('mk_5e', V5, 1, 70, T5 + 3 * H)]);
    const l5Mk = await sqlMk("select c.id, c.cantidad, c.precio_lista from public.compras c join public.furnis f on f.id = c.furni_id where f.sprite_id = $1 and c.estado = 'publicado' order by c.publicado_en", [V5]);
    await sqlMk("update public.compras set precio_lista = 2, moneda_lista = 'lingos' where id = $1", [l5Mk[3].id]);
    await quietoMk();
    await fotoMk([]);
    await merc([ofe(V5, 100, T5 + 2 * H), ofe(V5, 100, T5), ofe(V5, 100, T5), ofe(V5, 95, T5 + 20 * H), ofe(V5, 90, T5 + H), ofe(V5, 90, T5 + H), ofe(V5, 2, T5 + 3 * H)]);
    const f5 = await filasMk(V5);
    assert.deepEqual(casosMk(f5), [['precio_distinto', 2, true, null]]);
    assert.deepEqual(f5[0].correccion.map((c) => [c.lote_id, c.cantidad, c.que, c.precio, c.precio_antes, c.moneda_antes]).sort((a, b) => a[3] - b[3]),
      [[l5Mk[3].id, 1, 'precio', 2, 2, 'lingos'], [l5Mk[0].id, 1, 'precio_y_hora', 95, 100, 'creditos']], '2 L no son 2 cr; la unidad del lote de 3 que se cambio a 95');

    // 6) LTD: casa por su numero. Con otro numero, son dos; si la app no lo tiene, avisa pero no lo corrige sola.
    const L6 = 995006;
    await evMk([compraVs('mk_6a', L6, 1, 500, { numero_ltd: 45 }), compraVs('mk_6b', L6, 1, 500, { numero_ltd: 46 })]);
    await quietoMk();
    await fotoMk([{ sprite_id: L6, cantidad: 1, ltds: [46] }]);
    await merc([ofe(L6, 900, Date.now() - H, { numero_ltd: 45, tirada_ltd: 1500 })]);
    let f6 = await filasMk(L6);
    assert.deepEqual([casosMk(f6), f6[0].numero_ltd], [[['sin_publicar', 1, true, null]], 45], 'el #45 esta a la venta; el #46, en la mano');
    await merc([ofe(L6, 900, Date.now() - H, { numero_ltd: 47 })]);
    f6 = await filasMk(L6);
    assert.deepEqual(casosMk(f6), [['sin_registrar', 1, false, 'solo_aviso']], 'el #47 no es ninguno de los de la app');
    const L6b = 995016;
    await evMk([compraVs('mk_6c', L6b, 1, 500)]);
    await quietoMk();
    await fotoMk([{ sprite_id: L6, cantidad: 2, ltds: [45, 46] }]);
    await merc([ofe(L6b, 900, Date.now() - H, { numero_ltd: 12 })]);
    assert.deepEqual(casosMk(await filasMk(L6b)), [['sin_publicar', 1, false, 'ltd_sin_numero']]);
    assert.deepEqual(await filasMk(L6), [], 'los dos en la mano: nada que decir del Mercadillo');
    // Unidades con numero y sin numero del mismo furni: cada grupo lleva su cuenta.
    const L6e = 995026;
    await evMk([compraVs('mk_6e', L6e, 1, 500, { numero_ltd: 5 }), compraVs('mk_6f', L6e, 1, 500)]);
    await quietoMk();
    await fotoMk([{ sprite_id: L6e, cantidad: 1, ltds: [5] }]);
    await merc([ofe(L6e, 900, Date.now() - H)]);
    assert.deepEqual((await filasMk(L6e)).map((f) => [f.caso, f.automatico, f.numero_ltd, f.habbo.mano, f.app.mano]), [['sin_publicar', true, null, 0, 1]], 'el #5 de la mano no cuenta como la que falta');
    await fotoMk([{ sprite_id: L6, cantidad: 2, ltds: [45, 46] }]);
    // Sin tipo (LTD): el unico furni con ese sprite; con los dos espacios, el que tiene ese numero; si no, dudoso.
    await merc([ofe(L6, 900, Date.now() - H, { numero_ltd: 45, tipo: null })]);
    assert.deepEqual((await filasMk(L6)).map((f) => [f.tipo, f.numero_ltd]), [['suelo', 45]]);
    await evMk([compraVs('mk_6d', L6, 1, 500, { tipo: 'pared', numero_ltd: 80 })]);
    await quietoMk();
    await merc([ofe(L6, 900, Date.now() - H, { numero_ltd: 80, tipo: null }), ofe(L6, 900, Date.now() - H, { numero_ltd: 81, tipo: null }), ofe(L6, 900, Date.now() - H, { numero_ltd: 45, tipo: 'wall' })]);
    f6 = await filasMk(L6);
    assert.deepEqual(f6.map((f) => [f.tipo, f.numero_ltd, f.caso]).sort(), [['pared', 80, 'sin_publicar'], [null, null, 'dudoso'], ['pared', null, 'sin_registrar']].sort());

    // 7) Una foto con ofertas mal formadas: se guarda lo que vale, dice cuales no y no se corrige nada con ella.
    rMk = await merc([ofHel, 7, { ...ofe(V4, 80, Date.now()), offer_id: null }, { ...ofe(V4, 80, Date.now()), sprite_id: 'x' }, { ...ofe(V4, 80, Date.now()), precio_lista: 0 },
      { ...ofe(V4, 80, Date.now()), tipo: 'techo' }, { ...ofe(V4, 80, Date.now()), numero_ltd: 0 }, { ...ofe(V4, 80, Date.now()), caduca_en: 'manana' }, { ...ofHel }]);
    assert.deepEqual(rMk.errores.map((e) => e.indice), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.match(rMk.errores[7].error, /repetida/);
    fHel = (await filasMk(HEL))[0];
    assert.deepEqual([fHel.caso, fHel.automatico, fHel.freno], ['precio_distinto', false, 'foto_incompleta']);
    // Lo que caduco despues de la foto ya no esta a la venta; sin plazo conocido, solo cuenta el precio.
    rMk = await merc([{ ...ofHel, caduca_en: Date.now() - 1000 }]);
    assert.deepEqual([rMk.resumen.vencidas, (await filasMk(HEL))[0].caso], [1, 'sin_oferta']);
    rMk = await merc([{ ...ofHel, caduca_en: null }]);
    assert.deepEqual([rMk.resumen.cuadran, await filasMk(HEL)], [1, []]);
    // Un reloj adelantado no deja la foto en el futuro (las siguientes no quedarian «atrasadas»).
    await merc([ofHel], { leida_en: Date.now() + 5 * H });
    assert.equal((await sqlMk('select leida_en <= now() as bien from public.mercadillo_habbo'))[0].bien, true);
    assert.equal((await merc([ofHel])).guardada, true);

    // 8) Lo de otros kekos, lo manual y lo sin keko no entra en la cuenta de este keko.
    await evMk([compraVs('mk_8c', HEL, 5, 50)], tkMk3.token);
    await negMk.crearCompra({ furni_id: fHel.furni_id, cantidad: 4, precio_compra: 40, keko: 'zBodega' });
    await negMk.publicarFurni(fHel.furni_id, { cantidad: 4, precio_lista: 99, keko: 'zBodega' });
    await merc([{ ...ofHel, caduca_en: null }]);
    assert.deepEqual(await filasMk(HEL), []);

    // Con varios lotes en la mano, los que propone son los que tomaria el evento publicar (y el mismo reparto).
    const V8 = 995008;
    await evMk([compraVs('mk_8x', V8, 2, 50, { fecha: '2026-12-10' }), compraVs('mk_8y', V8, 2, 40, { fecha: '2026-12-02' }), compraVs('mk_8z', V8, 2, 45, { fecha: '2026-12-05' })]);
    await quietoMk();
    await fotoMk([{ sprite_id: V8, cantidad: 3 }]);
    const T8 = Date.now() - 600000;
    await merc([ofe(V8, 60, T8), ofe(V8, 60, T8), ofe(V8, 60, T8)]);
    const plan8 = (await filasMk(V8))[0];
    assert.equal(plan8.automatico, true);
    const pub8 = (await evMk([publicarVs('mk_8p', V8, 3, 60, T8)])).eventos[0].lotes;
    assert.deepEqual(plan8.correccion.map((x) => x.cantidad), [2, 1]);
    const origen8 = await sqlMk('select id, coalesce(origen_id, id) as origen, cantidad from public.compras where id = any($1::bigint[])', [pub8.map((l) => l.lote_id)]);
    assert.deepEqual(plan8.correccion.map((x) => [x.lote_id, x.cantidad]), pub8.map((l) => { const x = origen8.find((y) => y.id === l.lote_id); return [x.origen, x.cantidad]; }),
      'los mismos lotes, en el mismo orden (lo comprado antes, primero)');
    // Un furni de la app sin sprite no se puede comparar: se dice cuantas hay.
    await sqlMk('update public.furnis set sprite_id = null where sprite_id = $1', [V8]);
    assert.equal((await merc([ofHel])).resumen.publicadas_sin_sprite, 3);

    // 9) Casar ofertas y lotes, con casos al azar: nada se pierde ni se cuenta dos veces, y lo identico siempre casa.
    let semillaMk = 7;
    const azarMk = (n) => { semillaMk = (semillaMk * 1103515245 + 12345) % 2147483648; return semillaMk % n; };
    const sumaMk = (l) => l.reduce((s, x) => s + x.cantidad, 0);
    for (let v = 0; v < 150; v++) {
      const lotesZ = Array.from({ length: azarMk(5) }, (_, i) => ({ lote_id: i + 1, cantidad: 1 + azarMk(3), precio: [10, 20, null][azarMk(3)], publicado_en: azarMk(6) ? new Date(T5 + azarMk(4) * H).toISOString() : null }));
      const ofertasZ = Array.from({ length: azarMk(9) }, (_, i) => ({ offer_id: i + 1, precio: [10, 20, 30][azarMk(3)], publicado_en: azarMk(6) ? new Date(T5 + azarMk(4) * H + azarMk(4) * 60000).toISOString() : null }));
      const z = (await sqlMk('select public._casar_ofertas($1::jsonb, $2::jsonb) as r', [JSON.stringify(lotesZ), JSON.stringify(ofertasZ)]))[0].r;
      assert.equal(z.iguales + sumaMk(z.cambios) + z.ofertas.length, ofertasZ.length, 'todas las ofertas');
      const conHora = z.cambios.filter((c) => c.que !== '');
      assert.equal(conHora.length, z.cambios.length);
      assert.equal(sumaMk(lotesZ) - sumaMk(z.lotes), ofertasZ.length - z.ofertas.length, 'todas las unidades');
      assert.ok(!z.lotes.length || !z.ofertas.length, 'no sobra de los dos lados');
      for (const l of lotesZ) assert.ok(sumaMk(z.cambios.filter((c) => c.lote_id === l.lote_id)) + sumaMk(z.lotes.filter((x) => x.lote_id === l.lote_id)) <= l.cantidad);
      const mismas = (await sqlMk('select public._casar_ofertas($1::jsonb, $2::jsonb) as r', [JSON.stringify(lotesZ.map((l) => ({ ...l, precio: l.precio || 15 }))),
        JSON.stringify(lotesZ.flatMap((l) => Array.from({ length: l.cantidad }, () => ({ precio: l.precio || 15, publicado_en: l.publicado_en }))).map((o, i) => ({ ...o, offer_id: i + 1 })))]))[0].r;
      assert.deepEqual([mismas.iguales, mismas.cambios, mismas.ofertas, mismas.lotes], [sumaMk(lotesZ), [], [], []], 'lo identico casa entero');
    }
    // Si sobran ofertas, sobran las nuevas; si sobran lotes, los antiguos.
    const casar = async (l, o) => (await sqlMk('select public._casar_ofertas($1::jsonb, $2::jsonb) as r', [JSON.stringify(l), JSON.stringify(o)]))[0].r;
    const hMk = (n) => new Date(T5 + n * H).toISOString();
    let zMk = await casar([{ lote_id: 1, cantidad: 1, precio: 10, publicado_en: hMk(0) }], [{ offer_id: 5, precio: 30, publicado_en: hMk(9) }, { offer_id: 6, precio: 20, publicado_en: hMk(3) }]);
    assert.deepEqual([zMk.cambios.map((c) => c.precio), zMk.ofertas.map((o) => o.offer_id)], [[20], [5]]);
    zMk = await casar([{ lote_id: 1, cantidad: 1, precio: 10, publicado_en: hMk(0) }, { lote_id: 2, cantidad: 1, precio: 11, publicado_en: hMk(5) }], [{ offer_id: 5, precio: 30, publicado_en: hMk(9) }]);
    assert.deepEqual([zMk.cambios.map((c) => c.lote_id), zMk.lotes.map((l) => l.lote_id)], [[2], [1]]);
    // Lo que saldria de la mano: FIFO, partiendo lotes.
    const reparte = (await sqlMk('select public._repartir_ofertas($1::jsonb, $2::jsonb) as r', [JSON.stringify([{ lote_id: 9, cantidad: 2 }, { lote_id: 3, cantidad: 5 }]),
      JSON.stringify([{ offer_id: 4, precio: 12, publicado_en: hMk(4) }, { offer_id: 1, precio: 10, publicado_en: hMk(1) }, { offer_id: 2, precio: 10, publicado_en: hMk(1) }, { offer_id: 3, precio: 10, publicado_en: hMk(1) }])]))[0].r;
    assert.deepEqual(reparte.map((x) => [x.lote_id, x.cantidad, x.precio]), [[9, 2, 10], [3, 1, 10], [3, 1, 12]]);

    // 9b) El orden real de llegada: la del Mercadillo antes que la del inventario (que espera a la calma). El Sniper
    //     reenvia la misma lectura tras cada foto del inventario con cambios, y ahi se ve de verdad que paso.
    const V9 = 995009;
    const bitMk = (sprite) => sqlMk('select caso, veces, resuelta_en is not null as cerrada, habria_corregido_en is not null as corregiria, habria_leida_en, habria_inventario_en '
      + 'from public.mercadillo_diferencias where sprite_id = $1 order by id', [sprite]);
    const cortoMk = async (sprite) => (await bitMk(sprite)).map((d) => [d.caso, d.veces, d.cerrada, d.corregiria]);
    const horasMk = async () => (await sqlMk("select m.leida_en, i.recibido_en from public.mercadillo_habbo m join public.inventario_habbo i on i.propietario = m.propietario and i.keko = m.keko where m.keko = '-DemoNoche'"))[0];
    const respiro = () => new Promise((res) => setTimeout(res, 15));
    await evMk([compraVs('mk_9c', V9, 1, 70)]);
    await quietoMk();
    await fotoMk([{ sprite_id: V9, cantidad: 1 }]);
    await respiro();
    const of9 = ofe(V9, 90, Date.now() - 15000);
    const leida9 = Date.now();
    await merc([of9], { leida_en: leida9 });
    assert.deepEqual([casosMk(await filasMk(V9)), await cortoMk(V9)], [[['sin_registrar', 1, false, 'solo_aviso']], [['sin_registrar', 1, false, false]]], 'el inventario aun la tiene en la mano');
    await respiro();
    await fotoMk([]);
    assert.deepEqual([casosMk(await filasMk(V9)), await cortoMk(V9)], [[['sin_publicar', 1, true, null]], [['sin_registrar', 1, false, false]]], 'en vivo ya se ve; la bitacora espera la foto');
    const inv9 = (await horasMk()).recibido_en;
    await merc([of9], { leida_en: leida9 });
    assert.deepEqual(await cortoMk(V9), [['sin_registrar', 1, true, false], ['sin_publicar', 1, false, true]], 'el reenvio lo anota, y sigue siendo una sola lectura');
    // Con que dos fotos la habria corregido: las de la primera vez, aunque lleguen mas.
    const fotos9 = async () => (await bitMk(V9)).map((d) => [d.habria_leida_en && new Date(d.habria_leida_en).getTime(), d.habria_inventario_en && new Date(d.habria_inventario_en).getTime()]);
    assert.deepEqual(await fotos9(), [[null, null], [leida9, new Date(inv9).getTime()]]);
    await respiro();
    await fotoMk([{ sprite_id: 995998, cantidad: 1 }]);
    await merc([of9]);
    assert.deepEqual([(await cortoMk(V9))[1], (await fotos9())[1]], [['sin_publicar', 2, false, true], [leida9, new Date(inv9).getTime()]], 'una lectura nueva cuenta, y no pisa la primera');

    // 9c) El reloj del VPS adelantado 10 minutos: un reenvio conserva la hora de la primera vez. Si no, la misma lectura
    //     pasaria por nueva, contaria doble y taparia lo que se movio despues de leerla.
    const V10 = 995010;
    await evMk([compraVs('mk_10c', V10, 1, 70)]);
    await quietoMk();
    await fotoMk([]);
    const of10 = ofe(V10, 50, Date.now() - 15000);
    const adelantada = Date.now() + 10 * 60000;
    await merc([of10], { leida_en: adelantada });
    const hora10 = (await horasMk()).leida_en;
    assert.deepEqual([casosMk(await filasMk(V10)), await cortoMk(V10)], [[['sin_publicar', 1, true, null]], [['sin_publicar', 1, false, true]]]);
    await respiro();
    await sqlMk("update public.compras c set notas = 'movido' from public.furnis f where f.id = c.furni_id and f.sprite_id = $1", [V10]);
    await respiro();
    await fotoMk([{ sprite_id: 995998, cantidad: 2 }]);
    await merc([of10], { leida_en: adelantada });
    assert.equal(new Date((await horasMk()).leida_en).getTime(), new Date(hora10).getTime(), 'la hora guardada no se mueve');
    assert.deepEqual([casosMk(await filasMk(V10)), await cortoMk(V10)], [[['sin_publicar', 1, false, 'evento_posterior']], [['sin_publicar', 1, false, true]]], 'sigue frenada y no cuenta doble');
    await respiro();
    await merc([of10], { leida_en: adelantada + 1000 });
    assert.deepEqual([casosMk(await filasMk(V10)), await cortoMk(V10)], [[['sin_publicar', 1, true, null]], [['sin_publicar', 2, false, true]]], 'una lectura nueva si, aun con ese reloj');
    await respiro();
    assert.equal((await merc([of10])).guardada, true, 'y al corregirse el reloj no se queda bloqueada');

    // 9d) Lo que manda el Sniper delante de la foto la deja cuadrada: el publicar de una venta que Habbo no contesto
    //     (con la hora de la oferta y solo las unidades que salieron) y la venta de una oferta que ya no esta.
    const V11 = 995011;
    await evMk([compraVs('mk_11c', V11, 5, 70)]);
    await quietoMk();
    await fotoMk([{ sprite_id: V11, cantidad: 3 }]);
    const de11 = [ofe(V11, 60, Date.now() - 20000), ofe(V11, 60, Date.now() - 20000)];
    await evMk([publicarVs('mk_11p', V11, 2, 60, de11[0].caduca_en - H168Mk)]);
    await merc(de11);
    assert.deepEqual([await filasMk(V11), await cortoMk(V11)], [[], []]);
    await evMk([ventaVs('mk_11v', V11, 60, Date.now(), { keko: '-DemoNoche' })]);
    await merc([de11[0]]);
    assert.deepEqual([await filasMk(V11), await cortoMk(V11)], [[], []], 'ni una diferencia pasajera');

    // 10) Privado: la clave anon solo tiene la entrada del Sniper; cada usuario ve lo suyo y nadie escribe a mano.
    for (const [fn, args] of [['auditoria_mercadillo', { p_keko: '-DemoNoche' }], ['_comparar_mercadillo', { p_propietario: '00000000-0000-0000-0000-000000000000', p_keko: '-DemoNoche' }], ['_casar_ofertas', { p_lotes: [], p_ofertas: [] }]]) {
      assert.equal((await anonMk.rpc(fn, args)).error.code, '42501', fn + ' cerrada a la clave anon');
    }
    assert.equal((await mk.rpc('_comparar_mercadillo', { p_propietario: '00000000-0000-0000-0000-000000000000', p_keko: '-DemoNoche' })).error.code, '42501');
    for (const tabla of ['mercadillo_habbo', 'mercadillo_diferencias']) {
      assert.equal((await anonMk.from(tabla).select('keko').limit(1)).error.code, '42501');
      assert.ok((await mk.from(tabla).select('keko')).data.length > 0);
      assert.equal((await mk.from(tabla).delete().eq('keko', '-DemoNoche')).error.code, '42501', 'ni la app las cambia');
    }
    // La consulta de observacion: solo lectura, y cuenta lo que habria hecho.
    const observar = fs.readFileSync(path.join(__dirname, 'observar-mercadillo.sql'), 'utf8');
    assert.doesNotMatch(observar.replace(/--.*$/gm, ''), /\b(delete|drop|update|insert|truncate|alter|create)\b/i);
    const verObservar = async () => {
      await mk.pg.exec('begin transaction read only');
      const filas = (await mk.pg.query(observar)).rows;
      await mk.pg.exec('rollback');
      return filas;
    };
    // Las pasajeras (menos de 10 min y nunca se habrian corregido) se cuentan, pero no se listan. Lo que se habria
    // corregido sale siempre, dure lo que dure; y lo que sigue abierto, tambien.
    const deMk = (filas, sprite) => filas.filter((f) => new RegExp(String(sprite)).test(f.furni || '')).map((f) => f.estado);
    const pasajerasMk = (filas) => Number((/pasajeras sin listar (\d+)/.exec(filas.find((f) => f.keko === '-DemoNoche' && f.estado === 'FOTO').detalle) || [0, 0])[1]);
    let verMk = await verObservar();
    const cuantasMk = (await sqlMk("select count(*)::int as n from public.mercadillo_diferencias where resuelta_en is not null and habria_corregido_en is null"))[0].n;
    assert.ok(cuantasMk > 3);
    assert.equal(pasajerasMk(verMk), cuantasMk, 'dice cuantas aparto');
    assert.deepEqual(deMk(verMk, V9), ['LA CORREGIRIA SOLA · ya cuadra'], 'el sin_registrar que duro un instante no sale; lo que habria corregido, si');
    assert.ok(verMk.some((f) => f.estado === 'Solo aviso · sigue asi'), 'lo abierto sale aunque sea de ahora');
    await sqlMk("update public.mercadillo_diferencias set primera_vez = resuelta_en - interval '9 minutes 59 seconds' where sprite_id = $1", [V9]);
    assert.equal(deMk(await verObservar(), V9).length, 1, 'a 9:59, aun pasajera');
    await sqlMk("update public.mercadillo_diferencias set primera_vez = resuelta_en - interval '10 minutes' where sprite_id = $1", [V9]);
    verMk = await verObservar();
    assert.deepEqual([deMk(verMk, V9), pasajerasMk(verMk)], [['LA CORREGIRIA SOLA · ya cuadra', 'Solo aviso · ya cuadra'], cuantasMk - 1], 'a los 10 minutos ya no es pasajera');
    // Y ahora todas, con mas de 10 minutos.
    await sqlMk("update public.mercadillo_diferencias set primera_vez = primera_vez - interval '1 hour'");
    verMk = await verObservar();
    assert.equal(pasajerasMk(verMk), 0);
    assert.match(verMk.find((f) => new RegExp(String(V9)).test(f.furni || '') && /^LA CORREGIRIA/.test(f.estado)).detalle, /Con el Mercadillo leido a las \d\d-\d\d \d\d:\d\d:\d\d y el inventario recibido a las \d\d-\d\d \d\d:\d\d:\d\d\. /);
    assert.deepEqual(verMk.filter((f) => f.estado === 'FOTO').map((f) => [f.keko, /^Leida hace 0 min/.test(f.detalle), /no llego su foto/.test(f.detalle)]),
      [['-DemoNoche', true, false], ['Demo4.8', false, true]]);
    // La actividad: lo que aviso el Sniper de cada keko desde que llegan las fotos, contado aqui por otro camino.
    const actMk = (filas, keko = '-DemoNoche') => { const f = filas.filter((x) => x.keko === keko && x.estado === 'ACTIVIDAD'); assert.equal(f.length, 1, 'una fila por keko'); return f[0].detalle; };
    const numMk = (t) => { const m = /^Desde el (\d\d-\d\d \d\d:\d\d): (\d+) publicadas · (\d+) vendidas(?: \((\d+) sin lote, por asignar\))? · (\d+) retiradas · (\d+) caducadas que volvieron solas\. (Ultimo aviso: \d\d-\d\d \d\d:\d\d\.|Sin avisos todavia\.)$/.exec(t); assert.ok(m, t); return [2, 3, 4, 5, 6].map((i) => Number(m[i] || 0)); };
    const avisosMk = (await sqlMk("select tipo_evento, cantidad, datos, resultado from public.eventos_sniper where token_id = $1 and recibido_en >= greatest(timestamptz '2026-12-22 22:50Z', now() - interval '14 days')", [tkMk.id])).filter((e) => !(e.resultado || {}).ignorada);
    const totalMk = (si) => avisosMk.filter(si).reduce((s, e) => s + e.cantidad, 0);
    const antesMk = numMk(actMk(verMk));
    assert.deepEqual(antesMk, [totalMk((e) => e.tipo_evento === 'publicar'), totalMk((e) => e.tipo_evento === 'venta'), totalMk((e) => e.tipo_evento === 'venta' && e.resultado.por_asignar), totalMk((e) => e.tipo_evento === 'recuperar' && !e.datos.automatico), totalMk((e) => e.tipo_evento === 'recuperar' && e.datos.automatico)]);
    assert.ok(antesMk[0] > 5 && antesMk[1] > 0);
    assert.deepEqual([numMk(actMk(verMk, 'Demo4.8')), /Sin avisos todavia/.test(actMk(verMk, 'Demo4.8'))], [[0, 0, 0, 0, 0], true]);
    assert.deepEqual(verMk.filter((f) => f.keko === '-DemoNoche').slice(0, 2).map((f) => f.estado), ['FOTO', 'ACTIVIDAD'], 'arriba, antes de las diferencias');
    const meterMk = (id, token, tipo, cantidad, datos, resultado, cuando = 'now()') => sqlMk(`insert into public.eventos_sniper (propietario, token_id, id_externo, tipo_evento, sprite_id, cantidad, datos, resultado, recibido_en) select propietario, id, $2, $3, 1, $4, $5, $6, ${cuando} from public.tokens_sniper where id = $1`, [token, 'act_' + id, tipo, cantidad, JSON.stringify(datos), JSON.stringify(resultado)]);
    await meterMk('p', tkMk.id, 'publicar', 3, {}, {}); await meterMk('i', tkMk.id, 'publicar', 50, {}, { ignorada: true, causa: 'caducada', cantidad: 0 });
    await meterMk('v', tkMk.id, 'venta', 1, { keko: '-demonoche' }, { por_asignar: true }); await meterMk('w', tkMk.id, 'venta', 1, { keko: '-DemoNoche' }, { por_asignar: false });
    await meterMk('r', tkMk.id, 'recuperar', 2, {}, {}); await meterMk('a', tkMk.id, 'recuperar', 4, { automatico: true, causa: 'caducada', keko: '-DemoNoche' }, {});
    await meterMk('c', tkMk.id, 'compra', 60, {}, {}); await meterMk('o', tkMk3.id, 'publicar', 7, {}, {});
    for (const [n, cuando] of [['1', "timestamptz '2026-12-22 22:49Z'"], ['2', "least(timestamptz '2026-12-22 22:49Z', now() - interval '15 days')"]]) await meterMk('viejo' + n, tkMk.id, 'publicar', 90, {}, {}, cuando);
    await meterMk('justo', tkMk.id, 'publicar', 11, {}, {}, "greatest(timestamptz '2026-12-22 22:50Z', now() - interval '14 days') + interval '1 minute'");
    verMk = await verObservar();
    assert.deepEqual(numMk(actMk(verMk)).map((n, i) => n - antesMk[i]), [14, 2, 1, 2, 4], 'unidades de ese keko: sin lo ignorado, las compras, lo de otro keko ni lo de antes de las fotos');
    assert.deepEqual(numMk(actMk(verMk, 'Demo4.8')), [7, 0, 0, 0, 0]);
    await sqlMk("delete from public.eventos_sniper where id_externo like 'act_%'");
    const verHel = verMk.find((f) => /^LA CORREGIRIA SOLA · ya cuadra/.test(f.estado) && /1634/.test(f.furni) && /se perdio un publicar/.test(f.detalle));
    assert.match(verHel.detalle, new RegExp(`Habria hecho: publicar 1 und del lote ${loteHel} a 89 cr, publicada el \\d\\d-\\d\\d \\d\\d:\\d\\d\\. `));
    assert.ok(verMk.some((f) => /lote \d+ \(1 und\): a 95 cr, publicada el .* \(la app decia 100 cr, /.test(f.detalle)));
    assert.ok(verMk.some((f) => /No la toca: mano \+ a la venta no suman lo mismo/.test(f.detalle)));
    // La bitacora no crece para siempre, y la limpieza profunda del token se lleva las dos tablas de ese keko.
    await sqlMk("update public.mercadillo_diferencias set resuelta_en = now() - interval '61 days' where caso = 'sin_publicar' and resuelta_en is not null");
    await merc([ofHel]);
    assert.equal((await sqlMk("select count(*)::int as n from public.mercadillo_diferencias where resuelta_en < now() - interval '60 days'"))[0].n, 0);
    await fotoMk([], 'Demo4.8', tkMk3.token);
    assert.equal((await llamarMk({ token_sniper: tkMk3.token, keko: 'Demo4.8', ofertas: [ofe(1, 5, Date.now())] })).data.guardada, true);
    assert.deepEqual((await mk.rpc('auditoria_mercadillo', {})).data.kekos.map((k) => k.keko), ['Demo4.8', '-DemoNoche']);
    await negMk.revocarToken(tkMk.id);
    await negMk.borrarToken(tkMk.id, { limpieza: true });
    for (const tabla of ['mercadillo_habbo', 'mercadillo_diferencias']) {
      assert.deepEqual([...new Set((await sqlMk(`select keko from public.${tabla}`)).map((x) => x.keko))], ['Demo4.8'], tabla);
    }
    await mk.cerrar();
    ok('la foto del Mercadillo, en observacion (migracion 24): la Heladera (sin publicar, con el lote, el precio y la hora que pondria) y ningun lote cambia en ningun envio; solo corregiria si la suma cuadra, nada se movio despues de las DOS fotos y la foto vino completa; venta en camino, vuelta a la mano y lo no registrado solo avisan; varios precios, lingos, partes de un lote y LTD por numero; 150 casos al azar; el reenvio tras el inventario la aclara sin contar otra lectura ni moverle la hora (reloj adelantado); la bitacora cuenta lecturas nuevas, guarda las dos fotos y se cierra; cerrada a anon; la consulta de observacion es de solo lectura y aparta las pasajeras; la limpieza profunda la borra');

    // Sin la migracion 24 (una base con la 23): el Sniper recibe «no existe» y lo demas sigue; entra dos veces; sin la 23, no.
    const p23 = await crearClienteLocal({ omitir: ['20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await p23.crearUsuario('p23@prueba.local', 'clave-p23');
    await p23.auth.signInWithPassword({ email: 'p23@prueba.local', password: 'clave-p23' });
    const conexP23 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: p23 });
    await conexP23.iniciar();
    const tkP23 = await crearServicioNegocio({ conexion: conexP23, furnidata }).crearToken('Sniper-demo2');
    const mercP23 = () => p23.comoAnon().rpc('auditar_mercadillo', { token_sniper: tkP23.token, keko: '-DemoNoche', hotel: 'es', leida_en: Date.now(), ofertas: [] });
    assert.ok(['42883', 'PGRST202'].includes((await mercP23()).error.code), 'sin la 24: 404 en Supabase');
    assert.equal((await p23.comoAnon().rpc('auditar_inventario', { token_sniper: tkP23.token, keko: '-DemoNoche', hotel: 'es', inventario: [] })).error, null, 'la foto del inventario no depende de ella');
    const est23 = await crearServicioInstalacion().comprobar(p23.comoAnon());
    assert.deepEqual([est23.completa, est23.siguiente], [false, '20261020000000_foto_mercadillo.sql'], 'el asistente ve que falta la 24');
    const mig24 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261020000000_foto_mercadillo.sql'), 'utf8');
    // Supabase da por defecto permisos a anon y authenticated sobre lo nuevo: la migracion tiene que quitarlos.
    await p23.pg.exec('alter default privileges in schema public grant all on tables to anon, authenticated; '
      + 'alter default privileges in schema public grant execute on functions to anon, authenticated;');
    await p23.pg.exec(mig24);
    assert.equal((await mercP23()).data.guardada, true);
    assert.deepEqual((await p23.pg.query("select r.rolname || ' ' || c.relname || ' ' || p.priv as permiso from pg_class c cross join (values ('anon'), ('authenticated')) r(rolname) "
      + "cross join (values ('select'), ('insert'), ('update'), ('delete'), ('truncate')) p(priv) where c.relname in ('mercadillo_habbo', 'mercadillo_diferencias') and has_table_privilege(r.rolname, c.oid, p.priv) order by 1")).rows.map((x) => x.permiso),
    ['authenticated mercadillo_diferencias select', 'authenticated mercadillo_habbo select'], 'las tablas: solo leer, y solo con sesion');
    assert.deepEqual((await p23.pg.query("select r.rolname || ' ' || f.proname as permiso from pg_proc f cross join (values ('anon'), ('authenticated')) r(rolname) "
      + "where f.proname in ('_tipo_de_oferta', '_casar_ofertas', '_repartir_ofertas', '_comparar_mercadillo', '_anotar_diferencias_mercadillo', 'auditar_mercadillo', 'auditoria_mercadillo') "
      + "and f.pronamespace = 'public'::regnamespace and has_function_privilege(r.rolname, f.oid, 'execute') order by 1")).rows.map((x) => x.permiso),
    ['anon auditar_mercadillo', 'authenticated auditar_mercadillo', 'authenticated auditoria_mercadillo'], 'las internas, cerradas para todos');
    // Una base con la primera version de la 24 (nunca salio de las pruebas): correrla otra vez agrega lo que falta.
    await p23.pg.exec('alter table public.mercadillo_habbo drop column leida_bot; alter table public.mercadillo_diferencias drop column habria_leida_en, drop column habria_inventario_en;');
    await p23.pg.exec(mig24);
    assert.equal((await p23.pg.query('select count(*)::int as n from public.mercadillo_habbo')).rows[0].n, 1, 'correrla otra vez no borra lo guardado');
    assert.equal((await mercP23()).data.guardada, true);
    assert.equal((await crearServicioInstalacion().comprobar(p23.comoAnon())).siguiente, '20261021000000_auditoria_con_mercadillo.sql', 'el asistente ya ve la 24');
    await p23.cerrar();
    const p22b = await crearClienteLocal({ omitir: ['20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await assert.rejects(p22b.pg.exec(mig24), /Falta ejecutar antes 20261019000000_publicar_lo_caducado\.sql/, 'sin la 23 no entra');
    await p22b.cerrar();
    ok('la foto del Mercadillo sin la migracion 24 (base con la 23): el Sniper recibe que no existe y la foto del inventario sigue; el asistente ve que falta; entra dos veces sin perder nada; sin la 23 no entra');

    // ── La Auditoria con el Mercadillo y sus botones (migracion 25, v2.2.0 fase 3) ──
    // Los casos de la maqueta aprobada contra la base real: que muestra la Auditoria (una sola
    // lista) y que hace cada boton. Nada se corrige solo; si lo que viste ya cambio, 409.
    const ma = await crearClienteLocal();
    await ma.crearUsuario('ma@prueba.local', 'clave-ma');
    await ma.crearUsuario('mb@prueba.local', 'clave-mb');
    await ma.auth.signInWithPassword({ email: 'ma@prueba.local', password: 'clave-ma' });
    const conexMa = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: ma });
    await conexMa.iniciar();
    const SPR = { hel: 1634, gris: 7001, seto: 7002, lamp: 7003, fon: 7004, pat: 7005, dra: 7006, deco: 7007, hoy: 7008, ven: 7009, reg: 7010, mix: 7011, ltd: 7012, dos: 7013 };
    const fdMa = { estado: () => ({ disponible: false }), porSpriteId: (s, t) => (s === SPR.pat && t === 'suelo' ? { nombre: 'Patito Dientes de Sable Ámbar', classname: 'patito_ambar', revision: 9, sprite_id: s, tipo: t } : null) };
    const negMa = crearServicioNegocio({ conexion: conexMa, furnidata: fdMa });
    const anonMa = ma.comoAnon();
    const tkMa = (await negMa.crearToken('Sniper-demo2')).token;
    const tkMa3 = (await negMa.crearToken('Sniper-demo3')).token;
    const JD = '-DemoNoche';
    const sqlMa = async (q, p = []) => (await ma.pg.query(q, p)).rows;
    const H168 = 168 * H;
    const minuto = (t) => Math.floor(t / 60000) * 60000;
    let idOfMa = 5000;
    const ofMa = (sprite, precio, publicada, extra = {}) => ({ offer_id: ++idOfMa, sprite_id: sprite, tipo: 'suelo', precio_lista: precio, caduca_en: minuto(publicada) + H168, numero_ltd: null, ...extra });
    let manoMa = {};      // sprite -> { cantidad, ltds } o cantidad
    let ventaMa = [];     // las ofertas de Habbo
    const fotoMa = async (keko = JD, token = tkMa, mano = manoMa) => {
      const r = await anonMa.rpc('auditar_inventario', { token_sniper: token, keko, hotel: 'es',
        inventario: Object.entries(mano).filter(([, v]) => v).map(([s, v]) => ({ sprite_id: Number(s), tipo: 'suelo', ...(typeof v === 'object' ? v : { cantidad: v }) })) });
      assert.equal(r.error, null, JSON.stringify(r.error));
      return r.data;
    };
    const leeMa = async (keko = JD, token = tkMa, ofertas = ventaMa, extra = {}) => {
      const r = await anonMa.rpc('auditar_mercadillo', { token_sniper: token, keko, hotel: 'es', leida_en: Date.now(), ofertas, ...extra });
      assert.equal(r.error, null, JSON.stringify(r.error));
      assert.equal(r.data.guardada, true, JSON.stringify(r.data));
      return r.data;
    };
    const evMa = async (eventos, token = tkMa) => {
      const r = (await anonMa.rpc('registrar_eventos_sniper', { token_sniper: token, eventos })).data;
      assert.deepEqual(r.errores, []);
      return r;
    };
    // El tiempo pasa: lo guardado hasta ahora queda `h` horas atras (lotes, eventos, fotos y bitacora).
    const pasaMa = async (h = 1) => {
      const i = `interval '${h} hours'`;
      await sqlMa('alter table public.compras disable trigger user');
      await sqlMa(`update public.compras set actualizado_en = actualizado_en - ${i}`);
      await sqlMa('alter table public.compras enable trigger user');
      await sqlMa(`update public.eventos_sniper set recibido_en = recibido_en - ${i}`);
      await sqlMa(`update public.inventario_habbo set recibido_en = recibido_en - ${i}`);
      await sqlMa(`update public.mercadillo_habbo set leida_en = leida_en - ${i}, recibido_en = recibido_en - ${i}, leida_bot = leida_bot - ${h * H}`);
      await sqlMa(`update public.mercadillo_diferencias set primera_vez = primera_vez - ${i}`);
    };
    // Las dos fotos de ahora, y otra vez cuando lo que muestran ya no es reciente.
    const fijarMa = async () => { await pasaMa(); await fotoMa(); await leeMa(); await pasaMa(); await fotoMa(); await leeMa(); };
    const lotesMa = (sprite) => sqlMa('select c.id, c.estado, c.cantidad, c.keko, c.precio_lista::float as lista, c.moneda_lista, c.publicado_en, c.publicado_por, c.numero_ltd, c.precio_compra::float as costo, '
      + 'c.moneda_compra, c.origen_id, c.notas, c.fecha_compra::text as fecha from public.compras c join public.furnis f on f.id = c.furni_id where f.sprite_id = $1 order by c.id', [sprite]);
    const filaMa = (a, sprite) => a.filas.find((f) => f.sprite_id === sprite) || null;
    const tarjetaMa = (a, sprite) => a.mercado.find((f) => f.sprite_id === sprite) || null;
    const cajaMa = (x, caso) => (x.mercado ? x.mercado.cajas : x.cajas).find((c) => c.caso === caso) || null;
    const refMa = (sprite, extra) => ({ keko: JD, sprite_id: sprite, tipo: 'suelo', ...extra });
    const idsOf = (caja) => caja.ofertas.map((o) => o.offer_id);

    // 1) Sin foto del Mercadillo, como siempre: mismas filas y mismo numero que antes de la v2.2.0.
    await fotoMa(JD, tkMa, {});
    await fotoMa('Demo4.8', tkMa3, {});
    await evMa([compraVs('ma_hel', SPR.hel, 1, 70)]);
    let aMa = await negMa.auditoria(JD);
    assert.deepEqual([aMa.con_mercadillo, aMa.mercadillo, aMa.mercado, aMa.aclarando, aMa.pendientes, aMa.filas.map((f) => [f.sprite_id, f.categoria, f.mercado])],
      [true, null, [], [], 1, [[SPR.hel, 'faltante', undefined]]], 'sin foto del Mercadillo, un evento reciente no aclara nada: como hoy');
    assert.deepEqual(aMa.filas, (await ma.rpc('auditoria_inventario', { p_keko: JD })).data.filas);
    assert.deepEqual((await negMa.resumenAuditoria()).kekos.map((k) => [k.keko, k.pendientes, k.leida_en]).sort(), [[JD, 1, null], ['Demo4.8', 0, null]]);

    // 2) La Heladera: a la venta en Habbo y en la app en la mano. Recien vista se aclara sola; luego pide tu clic.
    const tHel = Date.now() - 25 * 60000;
    ventaMa = [ofMa(SPR.hel, 89, tHel)];
    await pasaMa();
    await leeMa();
    aMa = await negMa.auditoria(JD);
    assert.deepEqual([aMa.pendientes, aMa.filas, aMa.mercado, aMa.aclarando.map((x) => [x.sprite_id, x.caso, x.falta, x.unidades])],
      [0, [], [], [[SPR.hel, 'sin_publicar', 'inventario', 1]]], 'recien vista y con el inventario de antes: se aclara, sin contar');
    assert.ok(Math.abs(aMa.hasta - Date.now() - 10 * 60000) < 5000, 'diez minutos como mucho');
    assert.equal(aMa.mercadillo.conteo.aclarandose, 1);
    let rMa = await negMa.resumenAuditoria();
    assert.deepEqual([rMa.pendientes, rMa.hasta, rMa.kekos.map((k) => [k.keko, k.pendientes]).sort()], [0, aMa.hasta, [[JD, 0], ['Demo4.8', 0]]]);
    await fijarMa();
    aMa = await negMa.auditoria(JD);
    let fMa = filaMa(aMa, SPR.hel);
    assert.deepEqual([aMa.pendientes, aMa.aclarando, aMa.hasta, fMa.categoria, fMa.mercado.venta, fMa.mercado.siguen], [1, [], null, 'faltante', { habbo: 1, app: 0 }, 0]);
    let cMa = cajaMa(fMa, 'sin_publicar');
    assert.deepEqual([cMa.unidades, cMa.freno, cMa.ofertas.map((o) => o.precio), aMa.mercado], [1, null, [89], []], 'una sola tarjeta por furni');
    const conteoHel = aMa.mercadillo.conteo;
    assert.deepEqual([conteoHel.cuadran, conteoHel.ofertas, conteoHel.sin_publicar], [0, 1, 1]);
    // Otra oferta que la que viste: 409 y no toca nada.
    const antesHel = await lotesMa(SPR.hel);
    for (const otras of [[1], [idsOf(cMa)[0] + 1], [...idsOf(cMa), idsOf(cMa)[0] + 1]]) await rechaza(negMa.publicarOferta(refMa(SPR.hel, { ofertas: otras })), /cambió/);
    await rechaza(negMa.publicarOferta(refMa(SPR.hel, { ofertas: [] })), /Faltan las ofertas/);
    await rechaza(negMa.publicarOferta(refMa(SPR.gris, { ofertas: idsOf(cMa) })), /ya no está/);
    assert.deepEqual(await lotesMa(SPR.hel), antesHel);
    const pubHel = await negMa.publicarOferta(refMa(SPR.hel, { ofertas: idsOf(cMa) }));
    assert.deepEqual([pubHel.cantidad, pubHel.ventas], [1, 0]);
    assert.deepEqual((await lotesMa(SPR.hel)).map((l) => [l.id, l.estado, l.lista, l.moneda_lista, Date.parse(l.publicado_en), l.publicado_por, l.keko, l.costo]),
      [[antesHel[0].id, 'publicado', 89, 'creditos', minuto(tHel), 'sniper', JD, 70]], 'el mismo lote, con el precio y la hora de Habbo');
    await rechaza(negMa.publicarOferta(refMa(SPR.hel, { ofertas: idsOf(cMa) })), /ya no está/, 'dos clics: el segundo no hace nada');
    aMa = await negMa.auditoria(JD);
    assert.deepEqual([aMa.pendientes, aMa.filas, aMa.mercado, aMa.mercadillo.conteo.cuadran], [0, [], [], 1], 'sin esperar otra foto, cuadra');

    // 3) Heladera Gris: 4 en la app y 1 en Habbo, con 1 a la venta. Las otras 2 siguen como faltantes.
    await evMa([compraVs('ma_gris1', SPR.gris, 1, 30), compraVs('ma_gris2', SPR.gris, 3, 35)]);
    ventaMa.push(ofMa(SPR.gris, 60, Date.now() - 5 * H));
    manoMa[SPR.gris] = 1;
    await fijarMa();
    aMa = await negMa.auditoria(JD);
    fMa = filaMa(aMa, SPR.gris); cMa = cajaMa(fMa, 'sin_publicar');
    assert.deepEqual([fMa.diferencia, cMa.unidades, cMa.freno, cMa.habbo, cMa.app], [-3, 1, 'no_cuadra', { mano: 1, venta: 1 }, { mano: 4, venta: 0 }]);
    await negMa.publicarOferta(refMa(SPR.gris, { ofertas: idsOf(cMa) }));
    assert.deepEqual((await lotesMa(SPR.gris)).map((l) => [l.estado, l.cantidad, l.lista]), [['publicado', 1, 60], ['comprado', 3, null]], 'sale del lote mas antiguo');
    fMa = filaMa(await negMa.auditoria(JD), SPR.gris);
    assert.deepEqual([fMa.diferencia, fMa.mercado.cajas, fMa.mercado.venta], [-2, [], { habbo: 1, app: 1 }], 'y las otras 2 siguen faltando: tu clic no las esconde');
    manoMa[SPR.gris] = 3;

    // 4) Seto: volvio a la mano justo el lote que ya no esta a la venta (el nuevo, a 50), no el mas antiguo.
    await evMa([compraVs('ma_seto1', SPR.seto, 1, 20), compraVs('ma_seto2', SPR.seto, 2, 22)]);
    const tS1 = Date.now() - 50 * H; const tS2 = Date.now() - 30 * H;
    await evMa([publicarVs('ma_seto_p1', SPR.seto, 1, 45, tS1), publicarVs('ma_seto_p2', SPR.seto, 2, 50, tS2)]);
    // 5) Lampara: sobra 1 en la mano y las 3 publicadas siguen a la venta: es otra unidad.
    await evMa([compraVs('ma_lamp', SPR.lamp, 4, 100), publicarVs('ma_lamp_p', SPR.lamp, 3, 180, tS1)]);
    ventaMa.push(ofMa(SPR.seto, 45, tS1), ofMa(SPR.lamp, 180, tS1), ofMa(SPR.lamp, 180, tS1), ofMa(SPR.lamp, 180, tS1));
    manoMa[SPR.seto] = 2; manoMa[SPR.lamp] = 2;
    await fijarMa();
    aMa = await negMa.auditoria(JD);
    const [setoA, setoB] = await lotesMa(SPR.seto);
    fMa = filaMa(aMa, SPR.seto); cMa = cajaMa(fMa, 'volvieron');
    assert.deepEqual([fMa.categoria, fMa.diferencia, cMa.unidades, cMa.lotes.map((l) => [l.lote_id, l.cantidad, l.precio_lista, l.publicado_por, l.caducada]), fMa.mercado.siguen],
      ['sobrante', 2, 2, [[setoB.id, 2, 50, 'sniper', false]], 1]);
    assert.deepEqual([filaMa(aMa, SPR.lamp).diferencia, filaMa(aMa, SPR.lamp).mercado.cajas, filaMa(aMa, SPR.lamp).mercado.siguen, aMa.pendientes], [1, [], 3, 2]);
    // Ni un lote que sigue a la venta, ni mas unidades de las que faltan, ni un lote inventado.
    const mal4 = (extra) => negMa.resolverSinOferta(refMa(SPR.seto, { accion: 'volvio', ...extra }));
    await rechaza(mal4({ lotes: [{ lote_id: setoA.id, cantidad: 1 }] }), /cambió/);
    await rechaza(mal4({ lotes: [{ lote_id: setoB.id, cantidad: 3 }] }), /cambió/);
    await rechaza(mal4({ lotes: [{ lote_id: 999999, cantidad: 1 }] }), /cambió/);
    await rechaza(mal4({ lotes: [] }), /cuántas unidades/);
    await rechaza(mal4({ lotes: [{ lote_id: setoB.id, cantidad: 0 }] }), /cuántas unidades/);
    await rechaza(mal4({ lotes: [{ lote_id: setoB.id, cantidad: 1 }, { lote_id: setoB.id, cantidad: 1 }] }), /cuántas unidades/);
    await rechaza(mal4({ accion: 'otra', lotes: [{ lote_id: setoB.id, cantidad: 1 }] }), /No se sabe/);
    await mal4({ lotes: [{ lote_id: setoB.id, cantidad: 2 }] });
    assert.deepEqual((await lotesMa(SPR.seto)).map((l) => [l.id, l.estado, l.cantidad, l.lista, l.keko]), [[setoA.id, 'publicado', 1, 45, JD], [setoB.id, 'comprado', 2, null, JD]]);
    aMa = await negMa.auditoria(JD);
    assert.equal(filaMa(aMa, SPR.seto), null);
    await negMa.entradaAuditoria({ furni_id: filaMa(aMa, SPR.lamp).furni_id, keko: JD, cantidad: 1, precio: 100, moneda: 'creditos' });

    // 6) Fontana: publicada en la app y ya no esta en ningun lado. Se vendio, esta en otro keko o se borra.
    await evMa([compraVs('ma_fon', SPR.fon, 6, 80), publicarVs('ma_fon_p', SPR.fon, 6, 120, tS2)]);
    await fijarMa();
    aMa = await negMa.auditoria(JD);
    let tMa = tarjetaMa(aMa, SPR.fon); cMa = cajaMa(tMa, 'sin_oferta');
    const [fonA] = await lotesMa(SPR.fon);
    assert.deepEqual([tMa.decide, tMa.habbo, tMa.app, cMa.unidades, cMa.lotes.map((l) => [l.lote_id, l.cantidad, l.precio_lista]), aMa.pendientes, aMa.mercadillo.conteo.no_estan],
      [true, { mano: 0, venta: 0 }, { mano: 0, venta: 6 }, 6, [[fonA.id, 6, 120]], 1, 6]);
    await rechaza(negMa.resolverSinOferta(refMa(SPR.fon, { accion: 'volvio', lotes: [{ lote_id: fonA.id, cantidad: 1 }] })), /ya no está/, 'en la mano no hay ninguna de mas: no pudo volver');
    await negMa.vender(fonA.id, { cantidad: 2, precio_venta: 120, moneda_venta: 'creditos' });
    const mover6 = (hacia, cantidad = 1) => negMa.resolverSinOferta(refMa(SPR.fon, { accion: 'mover', hacia, lotes: [{ lote_id: fonA.id, cantidad }] }));
    await rechaza(mover6(' '), /Falta el keko/);
    await rechaza(mover6('-demonoche'), /el mismo/);
    await rechaza(mover6('x'.repeat(61)), /60 caracteres/);
    await mover6('demo4.8');
    await mover6('Bodega Uno');
    assert.deepEqual((await lotesMa(SPR.fon)).map((l) => [l.estado, l.cantidad, l.keko, l.lista, l.costo]),
      [['publicado', 2, JD, 120, 80], ['vendido', 2, JD, 120, 80], ['comprado', 1, 'Demo4.8', null, 80], ['comprado', 1, 'Bodega Uno', null, 80]], 'el keko que ya conoces, con su nombre; uno nuevo queda como manual');
    assert.deepEqual((await sqlMa('select nombre from public.kekos')).map((k) => k.nombre), ['Bodega Uno']);
    await negMa.resolverSinOferta(refMa(SPR.fon, { accion: 'borrar', lotes: [{ lote_id: fonA.id, cantidad: 1 }] }));
    assert.equal((await lotesMa(SPR.fon))[0].cantidad, 1);
    await negMa.resolverSinOferta(refMa(SPR.fon, { accion: 'borrar', lotes: [{ lote_id: fonA.id, cantidad: 1 }] }));
    assert.equal((await lotesMa(SPR.fon)).some((l) => l.id === fonA.id), false);
    assert.equal(tarjetaMa(await negMa.auditoria(JD), SPR.fon), null, 'resuelta');

    // 7) Patito: a la venta y la app no lo tiene. Entra ya publicado, un lote por precio, con el furni creado.
    const tP = Date.now() - 26 * H;
    ventaMa.push(ofMa(SPR.pat, 250, tP), ofMa(SPR.pat, 250, tP + 60000), ofMa(SPR.pat, 240, tP), ofMa(SPR.pat, 245, tP), ofMa(SPR.pat, 250, tP + 2 * H), ofMa(SPR.pat, 300, tP, { numero_ltd: 7 }));
    await fijarMa();
    aMa = await negMa.auditoria(JD);
    tMa = tarjetaMa(aMa, SPR.pat); cMa = cajaMa(tMa, 'sin_registrar');
    assert.deepEqual([tMa.furni_id, tMa.catalogo.nombre, cMa.unidades, cMa.ofertas.map((o) => o.precio).sort(), aMa.pendientes], [null, 'Patito Dientes de Sable Ámbar', 6, [240, 245, 250, 250, 250, 300], 1]);
    const alta7 = (ofertas, extra = {}) => negMa.agregarPublicada(refMa(SPR.pat, { ofertas, costo: 200, moneda: 'creditos', ...extra }));
    await rechaza(alta7(idsOf(cMa), { costo: '' }), /Falta El costo/);
    await rechaza(alta7(idsOf(cMa), { costo: -1 }), /mayor o igual a 0/);
    await rechaza(alta7([1]), /cambió/);
    await rechaza(alta7([idsOf(cMa)[0], idsOf(cMa)[0]]), /cambió/, 'la misma oferta dos veces, no');
    for (const p_costo of [null, -1]) assert.equal((await ma.rpc('agregar_publicada', { p_keko: JD, p_sprite_id: SPR.pat, p_tipo: 'suelo', p_ofertas: idsOf(cMa), p_costo })).error.code, 'PT400', 'la base tambien exige el costo');
    assert.equal((await lotesMa(SPR.pat)).length, 0);
    const de7 = (precio) => cMa.ofertas.filter((o) => o.precio === precio).map((o) => o.offer_id);
    const alta = await alta7([...de7(250), ...de7(300), ...de7(245)]);
    assert.deepEqual([alta.furni_creado, alta.cantidad, alta.lotes.length], [true, 5, 4]);
    assert.deepEqual((await lotesMa(SPR.pat)).map((l) => [l.estado, l.cantidad, l.lista, Date.parse(l.publicado_en), l.publicado_por, l.keko, l.numero_ltd, l.costo, l.notas]), [
      ['publicado', 1, 245, minuto(tP), 'sniper', JD, null, 200, 'Agregada desde la Auditoría del Mercadillo'],
      ['publicado', 2, 250, minuto(tP), 'sniper', JD, null, 200, 'Agregada desde la Auditoría del Mercadillo'],
      ['publicado', 1, 250, minuto(tP + 2 * H), 'sniper', JD, null, 200, 'Agregada desde la Auditoría del Mercadillo'],
      ['publicado', 1, 300, minuto(tP), 'sniper', JD, 7, 200, 'Agregada desde la Auditoría del Mercadillo']], 'la misma hora y precio, un lote; un LTD, siempre aparte');
    assert.deepEqual((await sqlMa('select nombre, classname, revision, tipo from public.furnis where sprite_id = $1', [SPR.pat])), [{ nombre: 'Patito Dientes de Sable Ámbar', classname: 'patito_ambar', revision: 9, tipo: 'suelo' }]);
    assert.ok((await lotesMa(SPR.pat)).every((l) => l.fecha <= new Date(tP + 3 * H).toISOString().slice(0, 10)), 'comprada, como tarde, el dia en que se publico');
    // Queda la de 240: no es mercancia, fuera de la auditoria. Otra nueva vuelve a aparecer; la quitada, no.
    aMa = await negMa.auditoria(JD);
    cMa = cajaMa(tarjetaMa(aMa, SPR.pat), 'sin_registrar');
    assert.deepEqual([cMa.unidades, cMa.ofertas.map((o) => o.precio)], [1, [240]]);
    assert.deepEqual((await negMa.quitarOfertas({ keko: '-demonoche', ofertas: idsOf(cMa) })).ofertas, 1);
    const quitada = idsOf(cMa)[0];
    aMa = await negMa.auditoria(JD);
    assert.deepEqual([aMa.pendientes, aMa.mercado, aMa.mercadillo.conteo.quitadas, aMa.mercadillo.quitadas.map((q) => [q.offer_id, q.nombre, q.precio])], [0, [], 1, [[quitada, 'Patito Dientes de Sable Ámbar', 240]]]);
    assert.equal(aMa.mercadillo.conteo.ofertas, aMa.mercadillo.conteo.cuadran, 'las quitadas no cuentan en «N de M cuadran»');
    ventaMa.push(ofMa(SPR.pat, 260, tP));
    await fijarMa();
    cMa = cajaMa(tarjetaMa(await negMa.auditoria(JD), SPR.pat), 'sin_registrar');
    assert.deepEqual([cMa.unidades, cMa.ofertas.map((o) => o.precio)], [1, [260]], 'solo la nueva');
    assert.equal((await negMa.quitarOfertas({ keko: JD, ofertas: [quitada], quitar: false })).ofertas, 1);
    assert.equal(cajaMa(tarjetaMa(await negMa.auditoria(JD), SPR.pat), 'sin_registrar').unidades, 2, 'incluida de nuevo');
    await negMa.quitarOfertas({ keko: JD, ofertas: [quitada] });
    ventaMa = ventaMa.filter((o) => o.offer_id !== quitada);
    await fijarMa();
    await negMa.quitarOfertas({ keko: JD, ofertas: idsOf(cMa) });
    assert.deepEqual((await sqlMa('select offer_id::int as o from public.exclusiones_mercadillo')).map((x) => x.o), idsOf(cMa), 'las de ofertas que ya no existen se van');
    await rechaza(negMa.quitarOfertas({ keko: 'Demo4.8', ofertas: [1] }), /Todavía no llegó el Mercadillo/);

    // 8) LTD Dragon: publicado sin numero a 950 y en Habbo el #112 a 900. Y un lote de 3 con 1 a otro precio.
    await evMa([compraVs('ma_dra', SPR.dra, 1, 600), publicarVs('ma_dra_p', SPR.dra, 1, 950, tS2)]);
    const furniMix = (await negMa.crearCompra({ nombre: 'Mezcla', cantidad: 3, precio_compra: 10, keko: JD })).furni_id;
    await sqlMa('update public.furnis set sprite_id = $1 where id = $2', [SPR.mix, furniMix]);
    await negMa.publicarFurni(furniMix, { cantidad: 3, precio_lista: 20, keko: JD });
    await sqlMa("update public.compras set publicado_en = $2 where furni_id = $1", [furniMix, new Date(tS2).toISOString()]);
    ventaMa.push(ofMa(SPR.dra, 900, tS2, { numero_ltd: 112 }), ofMa(SPR.mix, 20, tS2), ofMa(SPR.mix, 20, tS2), ofMa(SPR.mix, 17, tS2 + 3 * H));
    await fijarMa();
    aMa = await negMa.auditoria(JD);
    cMa = cajaMa(tarjetaMa(aMa, SPR.dra), 'precio_distinto');
    assert.deepEqual([cMa.freno, cMa.correccion.map((c) => [c.que, c.precio_antes, c.precio, c.numero_ltd])], ['ltd_sin_numero', [['precio', 950, 900, 112]]]);
    const corregir8 = (sprite, cambios) => negMa.corregirOferta(refMa(sprite, { cambios }));
    await rechaza(corregir8(SPR.dra, [{ ...cMa.correccion[0], precio: 901 }]), /cambió/);
    await rechaza(corregir8(SPR.dra, [{ ...cMa.correccion[0], numero_ltd: 113 }]), /#113/);
    await rechaza(corregir8(SPR.dra, []), /Falta qué corregir/);
    await corregir8(SPR.dra, cMa.correccion);
    assert.deepEqual((await lotesMa(SPR.dra)).map((l) => [l.estado, l.lista, l.numero_ltd, l.publicado_por, Date.parse(l.publicado_en)]), [['publicado', 900, 112, 'sniper', minuto(tS2)]]);
    cMa = cajaMa(tarjetaMa(aMa, SPR.mix), 'precio_distinto');
    assert.deepEqual([cMa.freno, cMa.correccion.map((c) => [c.que, c.cantidad, c.precio_antes, c.precio, c.numero_ltd])], [null, [['precio_y_hora', 1, 20, 17, null]]]);
    await rechaza(corregir8(SPR.mix, [cMa.correccion[0], cMa.correccion[0]]), /cambió/);
    await corregir8(SPR.mix, cMa.correccion);
    const mix = await lotesMa(SPR.mix);
    assert.deepEqual(mix.map((l) => [l.cantidad, l.lista, l.publicado_por, Date.parse(l.publicado_en), l.origen_id]),
      [[2, 20, 'manual', tS2, null], [1, 17, 'manual', minuto(tS2 + 3 * H), mix[0].id]], 'solo esa unidad cambia, y sigue «publicado por ti»');
    // El numero que ya tiene otro lote de ese keko no se pone dos veces.
    await evMa([compraVs('ma_dra2', SPR.dra, 1, 610), publicarVs('ma_dra2_p', SPR.dra, 1, 950, tS2)]);
    ventaMa.push(ofMa(SPR.dra, 900, tS2));
    await fijarMa();
    cMa = cajaMa(tarjetaMa(await negMa.auditoria(JD), SPR.dra), 'precio_distinto');
    assert.deepEqual(cMa.correccion.map((c) => [c.precio, c.numero_ltd]), [[900, null]]);
    await rechaza(corregir8(SPR.dra, [{ ...cMa.correccion[0], numero_ltd: 112 }]), /#112/);
    await corregir8(SPR.dra, cMa.correccion);
    aMa = await negMa.auditoria(JD);
    assert.deepEqual([aMa.pendientes, aMa.mercado, aMa.filas], [0, [], []]);

    // 8b) Un LTD en la mano sin numero y a la venta en Habbo: al publicarlo recibe el suyo. Y una venta que
    // llego antes (quedo por asignar) casa con lo que publicas.
    await evMa([compraVs('ma_ltd', SPR.ltd, 2, 500), compraVs('ma_dos', SPR.dos, 2, 20)]);
    ventaMa.push(ofMa(SPR.ltd, 700, tS2, { numero_ltd: 33 }), ofMa(SPR.ltd, 710, tS2 + 60000, { numero_ltd: 34 }), ofMa(SPR.dos, 30, tS2));
    await evMa([ventaVs('ma_dos_v', SPR.dos, 30, Date.now() - 2 * H, { keko: JD })]);
    await fijarMa();
    aMa = await negMa.auditoria(JD);
    cMa = cajaMa(filaMa(aMa, SPR.ltd), 'sin_publicar');
    assert.deepEqual([cMa.numero_ltd, cMa.ofertas.map((o) => [o.precio, o.numero_ltd])], [null, [[700, 33], [710, 34]]]);
    await negMa.publicarOferta(refMa(SPR.ltd, { ofertas: idsOf(cMa) }));
    assert.deepEqual((await lotesMa(SPR.ltd)).map((l) => [l.estado, l.cantidad, l.lista, l.numero_ltd]).sort((x, y) => x[3] - y[3]), [['publicado', 1, 700, 33], ['publicado', 1, 710, 34]]);
    assert.equal(filaMa(aMa, SPR.dos).diferencia, -2);
    const dos1 = await negMa.publicarOferta(refMa(SPR.dos, { ofertas: idsOf(cajaMa(filaMa(aMa, SPR.dos), 'sin_publicar')) }));
    assert.deepEqual([dos1.ventas, (await lotesMa(SPR.dos)).map((l) => [l.estado, l.cantidad]).sort()], [1, [['comprado', 1], ['vendido', 1]]]);
    await fijarMa();
    cMa = cajaMa(filaMa(await negMa.auditoria(JD), SPR.dos), 'sin_publicar');
    await negMa.publicarOferta(refMa(SPR.dos, { ofertas: idsOf(cMa) }));
    assert.deepEqual((await lotesMa(SPR.dos)).map((l) => [l.estado, l.cantidad]).sort(), [['publicado', 1], ['vendido', 1]], 'y la que sigue a la venta, otra vez');
    assert.equal((await negMa.auditoria(JD)).pendientes, 0);

    // 9) Lo que la lectura no puede juzgar: lo publicado (a mano) o vendido despues de ella.
    await evMa([compraVs('ma_hoy', SPR.hoy, 1, 40), compraVs('ma_ven', SPR.ven, 1, 40), publicarVs('ma_ven_p', SPR.ven, 1, 55, tS2)]);
    ventaMa.push(ofMa(SPR.ven, 55, tS2));
    manoMa[SPR.hoy] = 1;
    await fijarMa();
    const furniHoy = (await sqlMa('select id from public.furnis where sprite_id = $1', [SPR.hoy]))[0].id;
    await sqlMa('update public.compras set pendiente = false where furni_id = $1', [furniHoy]);
    await negMa.publicarFurni(furniHoy, { cantidad: 1, precio_lista: 66, keko: JD });
    await negMa.vender((await lotesMa(SPR.ven))[0].id, { precio_venta: 55, moneda_venta: 'creditos' });
    aMa = await negMa.auditoria(JD);
    assert.deepEqual([aMa.pendientes, aMa.filas, aMa.mercado, aMa.aclarando.map((x) => [x.sprite_id, x.caso, x.falta])], [0, [], [], [[SPR.hoy, 'recien', 'lectura']]],
      'lo que acabas de publicar se aclara, y lo que acabas de vender no sale como «sin registrar»');
    await sqlMa("update public.compras set publicado_en = now() - interval '20 minutes' where furni_id = $1", [furniHoy]);
    await sqlMa("update public.mercadillo_habbo set leida_en = now() - interval '40 minutes'");
    aMa = await negMa.auditoria(JD);
    fMa = filaMa(aMa, SPR.hoy);
    assert.deepEqual([aMa.pendientes, fMa.categoria, fMa.mercado], [1, 'sobrante', { cajas: [], venta: { habbo: 0, app: 1 }, nuevas: 1, siguen: 0 }], 'pasados 10 min: sobra en la mano, y la lectura (de antes) no dice si volvio');
    ventaMa = ventaMa.filter((o) => o.sprite_id !== SPR.ven);
    ventaMa.push(ofMa(SPR.hoy, 66, Date.now() - 20 * 60000));
    manoMa[SPR.hoy] = 0;
    await fijarMa();
    assert.equal((await negMa.auditoria(JD)).pendientes, 0);

    // 10) Decoracion quitada de la auditoria: 2 en la mano no prueban que la publicada volviera.
    await evMa([compraVs('ma_deco', SPR.deco, 1, 15), publicarVs('ma_deco_p', SPR.deco, 1, 25, tS2)]);
    manoMa[SPR.deco] = 2;
    ventaMa.push(ofMa(SPR.deco, 25, tS2));
    await fijarMa();
    fMa = filaMa(await negMa.auditoria(JD), SPR.deco);
    await negMa.excluirDeAuditoria({ keko: JD, sprite_id: SPR.deco, tipo: 'suelo', unidades: 2, habbo: fMa.habbo, app: fMa.app });
    ventaMa = ventaMa.filter((o) => o.sprite_id !== SPR.deco);
    await fijarMa();
    aMa = await negMa.auditoria(JD);
    tMa = tarjetaMa(aMa, SPR.deco);
    assert.deepEqual([filaMa(aMa, SPR.deco), tMa.cajas.map((c) => [c.caso, c.unidades, c.lotes.length])], [null, [['sin_oferta', 1, 1]]], 'no volvio: ya no esta a la venta');
    await negMa.resolverSinOferta(refMa(SPR.deco, { accion: 'borrar', lotes: tMa.cajas[0].lotes }));

    // 11) Un evento del Sniper que el inventario todavia no trae: se aclara (una compra acabada de llegar).
    await evMa([compraVs('ma_reg', SPR.reg, 2, 12)]);
    aMa = await negMa.auditoria(JD);
    assert.deepEqual([aMa.pendientes, aMa.aclarando.map((x) => [x.sprite_id, x.caso, x.falta, x.unidades])], [0, [[SPR.reg, 'evento', 'inventario', 2]]]);
    await sqlMa("update public.eventos_sniper set recibido_en = now() - interval '11 minutes' where id_externo = 'ma_reg'");
    await sqlMa("update public.inventario_habbo set recibido_en = now() - interval '12 minutes'");
    assert.deepEqual([(await negMa.auditoria(JD)).pendientes, filaMa(await negMa.auditoria(JD), SPR.reg).categoria], [1, 'faltante'], 'a los 10 minutos ya es una diferencia');
    // Un evento de OTRO keko no aclara nada aqui.
    await evMa([compraVs('ma_reg3', SPR.reg, 1, 12)], tkMa3);
    assert.equal((await negMa.auditoria(JD)).pendientes, 1);
    // Lo que se publico en Habbo sin que llegara el evento, con un evento posterior: se espera otra lectura.
    manoMa[SPR.reg] = 1;
    ventaMa.push(ofMa(SPR.reg, 33, Date.now() - H));
    await fijarMa();
    await evMa([compraVs('ma_reg4', SPR.reg, 1, 12)]);
    aMa = await negMa.auditoria(JD);
    assert.deepEqual([aMa.filas.map((f) => f.sprite_id), aMa.aclarando], [[SPR.reg], []], 'la diferencia ya estaba: sigue a la vista');
    assert.ok(cajaMa(filaMa(aMa, SPR.reg), 'sin_publicar').evento_en, 'y la caja sabe que hay un evento mas nuevo que las fotos');

    // 12) El resumen dice lo mismo que la Auditoria de cada keko (el numero del menu y los avisos).
    await leeMa('Demo4.8', tkMa3, [ofMa(SPR.fon, 120, tS2)]);
    await pasaMa();
    rMa = await negMa.revisionAuditoria();
    for (const k of rMa.kekos) {
      const a = await negMa.auditoria(k.keko);
      const ver = (x) => [x.pendientes, x.hasta, x.filas.filter((f) => ['sobrante', 'faltante', 'ltd'].includes(f.categoria)).map((f) => [f.sprite_id, f.categoria, f.mercado.cajas.map((c) => [c.caso, c.unidades])]),
        x.mercado.map((t) => [t.sprite_id, t.decide, t.cajas.map((c) => [c.caso, c.unidades])]), x.aclarando.map((t) => t.sprite_id)];
      assert.deepEqual(ver(k), ver(a), k.keko);
    }
    assert.deepEqual([rMa.pendientes, rMa.kekos.map((k) => k.pendientes).reduce((x, y) => x + y, 0), rMa.kekos.length], [rMa.pendientes, rMa.pendientes, 2]);
    assert.ok(rMa.pendientes >= 2);
    assert.deepEqual(Object.keys((await negMa.resumenAuditoria()).kekos[0]).sort(), ['hasta', 'keko', 'leida_en', 'pendientes', 'recibido_en', 'resumen'], 'a la interfaz, sin el detalle');

    // 13) Cada usuario lo suyo: otro no ve ni resuelve nada de aqui, ni con los numeros de tus lotes.
    const mb = ma.comoAnon();
    await mb.auth.signInWithPassword({ email: 'mb@prueba.local', password: 'clave-mb' });
    const todoMa = JSON.stringify(await sqlMa('select * from public.compras order by id'));
    assert.deepEqual((await mb.rpc('resumen_auditoria_mercadillo')).data, { kekos: [] });
    assert.deepEqual((await mb.rpc('auditoria_con_mercadillo', { p_keko: null })).data, { keko: null, kekos: [], recientes: [], mercadillo: null });
    assert.equal((await mb.rpc('auditoria_con_mercadillo', { p_keko: JD })).error.code, 'PT404');
    const unaOf = ventaMa[ventaMa.length - 1].offer_id;
    for (const [fn, args] of [['publicar_oferta', { p_ofertas: [unaOf] }], ['corregir_oferta', { p_cambios: [{ lote_id: mix[0].id, cantidad: 1, precio: 1, publicado_en: null }] }],
      ['resolver_sin_oferta', { p_accion: 'borrar', p_lotes: [{ lote_id: mix[0].id, cantidad: 1 }] }], ['agregar_publicada', { p_ofertas: [unaOf], p_costo: 1 }]]) {
      const x = { p_keko: JD, p_sprite_id: SPR.reg, p_tipo: 'suelo', ...args };
      assert.equal((await mb.rpc(fn, x)).error.code, 'PT404', fn + ': de otro usuario');
      assert.ok(['42501', 'PGRST202'].includes((await anonMa.rpc(fn, x)).error.code), fn + ': cerrada para la clave anon');
    }
    assert.equal((await mb.rpc('quitar_ofertas', { p_keko: JD, p_ofertas: [unaOf] })).error.code, 'PT404');
    assert.deepEqual((await mb.from('exclusiones_mercadillo').select('*')).data, [], 'RLS');
    assert.equal(JSON.stringify(await sqlMa('select * from public.compras order by id')), todoMa, 'ningun lote cambio');
    for (const fn of ['auditoria_con_mercadillo', 'resumen_auditoria_mercadillo', 'mercadillo_en_vivo', 'quitar_ofertas']) {
      assert.equal((await anonMa.rpc(fn, fn === 'quitar_ofertas' ? { p_keko: JD, p_ofertas: [1] } : fn === 'auditoria_con_mercadillo' ? { p_keko: JD } : {})).error.code, '42501', fn);
    }
    // La limpieza profunda del keko se lleva tambien sus exclusiones.
    assert.ok((await sqlMa('select count(*)::int as n from public.exclusiones_mercadillo'))[0].n > 0);
    const idTk = (await sqlMa("select id from public.tokens_sniper where nombre = 'Sniper-demo2'"))[0].id;
    await negMa.revocarToken(idTk);
    assert.equal((await ma.rpc('eliminar_tokens_sniper', { p_ids: [idTk], p_limpieza: true })).error, null);
    assert.equal((await sqlMa('select count(*)::int as n from public.exclusiones_mercadillo'))[0].n, 0);
    await conexMa.detener();
    await ma.cerrar();
    ok('la Auditoria con el Mercadillo (migracion 25): una sola lista, cada furni una vez con sus dos cuentas; lo recien movido se aclara 10 minutos sin contar; publicar lo que esta a la venta (precio y hora de Habbo), devolver justo el lote que ya no esta, moverlo de keko, borrarlo o agregar ya publicado lo que la app no tenia; poner el numero de un LTD; quitar una oferta y volver a incluirla; si lo que viste cambio, 409 y ningun lote se toca; el numero del menu dice lo mismo; cada usuario lo suyo');

    // Sin la migracion 25 (una base con la 24): la Auditoria, como siempre, y los botones piden instalarla.
    const m24 = await crearClienteLocal({ omitir: ['20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await m24.crearUsuario('m24@prueba.local', 'clave-m24');
    await m24.auth.signInWithPassword({ email: 'm24@prueba.local', password: 'clave-m24' });
    const conexM24 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: m24 });
    await conexM24.iniciar();
    const negM24 = crearServicioNegocio({ conexion: conexM24, furnidata: fdMa });
    const tk24 = (await negM24.crearToken('Sniper-demo2')).token;
    const manda24 = async (fn, args) => assert.equal((await m24.comoAnon().rpc(fn, { token_sniper: tk24, keko: JD, hotel: 'es', ...args })).error, null);
    await manda24('auditar_inventario', { inventario: [{ sprite_id: 7001, tipo: 'suelo', cantidad: 2 }] });
    await m24.comoAnon().rpc('registrar_eventos_sniper', { token_sniper: tk24, eventos: [compraVs('m24_c', 7001, 1, 9)] });
    await manda24('auditar_mercadillo', { leida_en: Date.now(), ofertas: [ofMa(7001, 20, Date.now() - H)] });
    const a24 = await negM24.auditoria(JD);
    assert.deepEqual([a24.con_mercadillo, a24.mercadillo, a24.mercado, a24.pendientes, a24.hasta, a24.filas.map((f) => [f.categoria, f.diferencia, f.mercado])], [false, null, [], 1, null, [['sobrante', 1, undefined]]]);
    const r24 = await negM24.resumenAuditoria();
    assert.deepEqual([r24.pendientes, r24.kekos.map((k) => [k.keko, k.pendientes])], [1, [[JD, 1]]]);
    for (const [fn, args] of [['publicarOferta', { ofertas: [1] }], ['corregirOferta', { cambios: [{ lote_id: 1, cantidad: 1, precio: 5 }] }],
      ['resolverSinOferta', { accion: 'borrar', lotes: [{ lote_id: 1, cantidad: 1 }] }], ['agregarPublicada', { ofertas: [1], costo: 5 }], ['quitarOfertas', { ofertas: [1] }]]) {
      await assert.rejects(negM24[fn]({ keko: JD, sprite_id: 7001, tipo: 'suelo', ...args }), (e) => e.code === 428 && /20261021000000_auditoria_con_mercadillo/.test(e.message), fn);
    }
    const mig25 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261021000000_auditoria_con_mercadillo.sql'), 'utf8');
    // Con los permisos que Supabase da por defecto a lo nuevo: la migracion los tiene que quitar.
    await m24.pg.exec('alter default privileges in schema public grant all on tables to anon, authenticated; alter default privileges in schema public grant execute on functions to anon, authenticated;');
    assert.equal((await crearServicioInstalacion().comprobar(m24.comoAnon())).siguiente, '20261021000000_auditoria_con_mercadillo.sql');
    await m24.pg.exec(mig25);
    assert.equal((await crearServicioInstalacion().comprobar(m24.comoAnon())).completa, true);
    assert.equal((await negM24.auditoria(JD)).mercadillo.conteo.ofertas, 1);
    await negM24.quitarOfertas({ keko: JD, ofertas: [idOfMa] });
    await m24.pg.exec(mig25);
    assert.equal((await negM24.auditoria(JD)).mercadillo.conteo.quitadas, 1, 'correrla otra vez no borra lo que quitaste');
    assert.deepEqual((await m24.pg.query("select r.rolname || ' ' || p.priv as permiso from (values ('anon'), ('authenticated')) r(rolname) cross join (values ('select'), ('insert'), ('update'), ('delete'), ('truncate')) p(priv) "
      + "where has_table_privilege(r.rolname, 'public.exclusiones_mercadillo', p.priv)")).rows.map((x) => x.permiso), ['authenticated select']);
    assert.deepEqual((await m24.pg.query("select r.rolname || ' ' || f.proname as permiso from pg_proc f cross join (values ('anon'), ('authenticated')) r(rolname) where f.pronamespace = 'public'::regnamespace "
      + "and f.proname in ('_ofertas_con_numero', '_auditoria_extras', '_diferencia_mercadillo', 'auditoria_con_mercadillo', 'resumen_auditoria_mercadillo', 'mercadillo_en_vivo', 'publicar_oferta', 'corregir_oferta', 'resolver_sin_oferta', 'agregar_publicada', 'quitar_ofertas') "
      + "and has_function_privilege(r.rolname, f.oid, 'execute') order by 1")).rows.map((x) => x.permiso),
    ['agregar_publicada', 'auditoria_con_mercadillo', 'corregir_oferta', 'mercadillo_en_vivo', 'publicar_oferta', 'quitar_ofertas', 'resolver_sin_oferta', 'resumen_auditoria_mercadillo'].map((x) => 'authenticated ' + x), 'las internas, cerradas para todos');
    await conexM24.detener();
    await m24.cerrar();
    const m23 = await crearClienteLocal({ omitir: ['20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await assert.rejects(m23.pg.exec(mig25), /Falta ejecutar antes 20261020000000_foto_mercadillo\.sql/, 'sin la 24 no entra');
    await m23.cerrar();
    ok('la Auditoria con el Mercadillo sin la migracion 25 (base con la 24): la lista y el numero de siempre, y los botones nuevos piden instalarla (428); entra dos veces sin perder lo que quitaste, sin abrir nada a la clave anon; sin la 24 no entra');

    // ── Limpieza de los fantasmas de antes de la 1.10.0 (scripts/limpiar-fantasmas, SQL Editor) ──
    // Lo caducado que volvio a la mano, se registro con «Entrada con costo» y se volvio a publicar dejo
    // el lote viejo en Publicado. Los tres SQL se corren como en el SQL Editor (sin RLS, una transaccion).
    // Desde la v1.10.1 exigen la huella (la entrada de la Auditoria), y el aviso de la app
    // (backend/core/fantasmas.js) usa la misma regla: deben dar las mismas filas.
    const sqlFz = (n) => fs.readFileSync(path.join(__dirname, 'limpiar-fantasmas', n), 'utf8');
    const planFz = (s) => s.slice(s.indexOf('-- >>> PLAN'), s.indexOf('-- <<< PLAN'));
    assert.ok(planFz(sqlFz('1-revisar.sql')).length > 1000);
    assert.equal(planFz(sqlFz('1-revisar.sql')), planFz(sqlFz('2-limpiar.sql')), 'revisar y limpiar usan el mismo plan');
    assert.doesNotMatch(sqlFz('1-revisar.sql').replace(/--.*$/gm, ''), /\b(delete|drop|update|insert|truncate)\b/i, 'revisar no cambia nada (y el SQL Editor no avisa de nada destructivo)');
    // «Expirado» de Habbo es solo un aviso (lo midio el Sniper el 09-10-2026: marcarlo no mueve nada a
    // la mano): ningun texto le pide al usuario recoger nada.
    for (const archivo of ['scripts/limpiar-fantasmas/1-revisar.sql', 'scripts/limpiar-fantasmas/2-limpiar.sql', 'backend/core/fantasmas.js',
      'public/js/componentes/Fantasmas.js', 'public/js/vistas/Inventario.js', 'public/js/componentes/base.js']) {
      assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', archivo), 'utf8'), /rec[oó]g|saques del mercadillo/i, archivo + ': no hay nada que recoger en «Expirado»');
    }
    const { planFantasmas, CADUCIDAD_H: caducidadFz, NOTA_ENTRADA: notaFz } = require('../backend/core/fantasmas');
    assert.equal(caducidadFz, lotesJs.CADUCIDAD_MERCADILLO_H, 'las 168 h del aviso son las de la interfaz y la base');
    assert.ok(planFz(sqlFz('1-revisar.sql')).includes(`'${notaFz}'`), 'la huella del script es la nota de negocio.entradaAuditoria');
    const fz = await crearClienteLocal();
    await fz.crearUsuario('fz@prueba.local', 'clave-fz');
    await fz.auth.signInWithPassword({ email: 'fz@prueba.local', password: 'clave-fz' });
    const conexFz = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: fz });
    await conexFz.iniciar();
    const negFz = crearServicioNegocio({ conexion: conexFz, furnidata });
    const anonFz = fz.comoAnon();
    const tkFz = await negFz.crearToken('VPS Ux');
    const tkViejoFz = await negFz.crearToken('VPS Viejo');
    const fotoFz = async (inventario, keko = 'Sol_Demo', token = tkFz.token) => {
      const r = await anonFz.rpc('auditar_inventario', { token_sniper: token, keko, hotel: 'es', inventario });
      assert.equal(r.error, null);
      return r.data;
    };
    const evFz = (eventos, token = tkFz.token) => enSuMomento(fz.pg, eventos, async () => {
      const r = await anonFz.rpc('registrar_eventos_sniper', { token_sniper: token, eventos });
      assert.equal(r.error, null);
      return r.data;
    });
    const sqlQFz = async (q, p = []) => (await fz.pg.query(q, p)).rows;
    const correrFz = async (n) => { const rs = await fz.pg.exec(sqlFz(n)); return rs[rs.length - 1].rows; };
    const idsFz = (x) => (Array.isArray(x) ? x : String(x || '').replace(/[{}]/g, '').split(',').filter(Boolean)).map(Number).sort((a, b) => a - b);
    const haceFz = (dias) => Date.now() - dias * 24 * H;
    const publicadoFz = async (id, sprite, extra = {}, fecha = haceFz(8)) => {
      const c = await evFz([compraVs(id + '_c', sprite, 1, 50, extra)]);
      await negFz.activarPendientes({ furni_id: c.eventos[0].furni_id });
      return (await evFz([publicarVs(id + '_p', sprite, 1, 60, fecha, extra)])).eventos[0].lotes[0].lote_id;
    };
    // Un fantasma: comprado, publicado hace 8 dias, volvio a la mano, «Entrada con costo» y (si
    // republicar) vuelto a publicar por el Sniper.
    const fantasmaFz = async (id, sprite, { compradas = 1, publicadas = 1, republicar = 1, ltd = null, fechaRe = Date.now(), token = tkFz.token, keko = 'Sol_Demo' } = {}) => {
      const extra = ltd ? { numero_ltd: ltd } : {};
      const c = await evFz([compraVs(id + '_c', sprite, compradas, 50, extra)], token);
      const furni = c.eventos[0].furni_id;
      await negFz.activarPendientes({ furni_id: furni });
      const p1 = await evFz([publicarVs(id + '_p1', sprite, publicadas, 60, haceFz(8), extra)], token);
      await negFz.entradaAuditoria({ furni_id: furni, cantidad: publicadas, precio: 50, keko, numero_ltd: ltd });
      const p2 = republicar ? await evFz([publicarVs(id + '_p2', sprite, republicar, 62, fechaRe, extra)], token) : null;
      return { furni, viejo: p1.eventos[0].lotes.map((l) => l.lote_id), nuevo: p2 && p2.eventos[0].lotes.map((l) => l.lote_id) };
    };
    await fotoFz([]);
    await fotoFz([], 'Viejo', tkViejoFz.token);
    const dragonFz = await fantasmaFz('fz1', 995001);
    const sofaFz = await fantasmaFz('fz2', 995002, { compradas: 2, publicadas: 2, republicar: 2 });
    const fusionFz = await fantasmaFz('fz3', 995003, { compradas: 3, publicadas: 1, republicar: 1 });
    const patitaFz = await fantasmaFz('fz4', 995004, { ltd: 117 });
    const enManoFz = await fantasmaFz('fz9', 995009, { republicar: 0 });
    const realFz = await publicadoFz('fz5', 995005);
    const tardeFz = await publicadoFz('fz6', 995006, {}, Date.now() - 168 * H - 10 * 60000);
    const margenFz = await publicadoFz('fz12', 995012, {}, Date.now() - 168 * H - 25 * 60000);
    const ltdSoloFz = await publicadoFz('fz7', 995007, { numero_ltd: 200 });
    await fantasmaFz('fz8', 995008, { ltd: 300, fechaRe: haceFz(8) });
    const sobraFz = await publicadoFz('fz10', 995010);
    const vigenteFz = await publicadoFz('fz11', 995011, {}, Date.now());
    // Sin huella: una oferta real que aun no se ve en la mano (nadie la volvio a registrar), una que se arreglo con
    // «+ Compra» (sin la nota de la Auditoria), una entrada de ANTES de que caducara y menos entradas
    // que caducadas.
    const furniDeFz = async (lote) => (await sqlQFz('select furni_id from public.compras where id = $1', [lote]))[0].furni_id;
    await publicadoFz('fz16', 995016);
    const compraManualFz = await publicadoFz('fz17', 995017);
    await negFz.crearCompra({ furni_id: await furniDeFz(compraManualFz), cantidad: 1, precio_compra: 50, keko: 'Sol_Demo' });
    const antesFz = await publicadoFz('fz18', 995018);
    const entradaAntesFz = await negFz.entradaAuditoria({ furni_id: await furniDeFz(antesFz), cantidad: 1, precio: 50, keko: 'Sol_Demo' });
    await sqlQFz("update public.compras set fecha_compra = (now() - interval '10 days')::date where id = $1", [entradaAntesFz.id]);
    const pocasFz = await evFz([compraVs('fz19_c', 995019, 2, 50)]);
    await negFz.activarPendientes({ furni_id: pocasFz.eventos[0].furni_id });
    await evFz([publicarVs('fz19_p', 995019, 2, 60, haceFz(8))]);
    await negFz.entradaAuditoria({ furni_id: pocasFz.eventos[0].furni_id, cantidad: 1, precio: 50, keko: 'Sol_Demo' });
    // Con huella por la hora del equipo: caduco ayer a las 02:00 UTC (la noche anterior en Colombia) y la
    // entrada lleva la fecha local de esa noche, un dia antes que la UTC.
    const ayerFz = new Date();
    ayerFz.setUTCDate(ayerFz.getUTCDate() - 1);
    ayerFz.setUTCHours(2, 0, 0, 0);
    const husoFz = await publicadoFz('fz20', 995020, {}, ayerFz.getTime() - 168 * H);
    const entradaHusoFz = await negFz.entradaAuditoria({ furni_id: await furniDeFz(husoFz), cantidad: 1, precio: 50, keko: 'Sol_Demo' });
    await sqlQFz('update public.compras set fecha_compra = $2::date where id = $1', [entradaHusoFz.id, new Date(ayerFz.getTime() - 24 * H).toISOString().slice(0, 10)]);
    await negFz.crearKeko('Bodega');
    const bodegaFz = await negFz.crearCompra({ furni_id: dragonFz.furni, cantidad: 1, precio_compra: 40, keko: 'Bodega' });
    await negFz.publicarLote(bodegaFz.id, { precio_lista: 80 });
    const sinKekoFz = await negFz.crearCompra({ furni_id: dragonFz.furni, cantidad: 1, precio_compra: 40 });
    await negFz.publicarLote(sinKekoFz.id, { precio_lista: 80 });
    await sqlQFz("update public.compras set publicado_en = now() - interval '8 days' where id = any($1)", [[bodegaFz.id, sinKekoFz.id]]);
    const viejoFz = await fantasmaFz('fz14', 995014, { token: tkViejoFz.token, keko: 'Viejo' });
    await fotoFz([], 'Viejo', tkViejoFz.token);
    await sqlQFz("update public.inventario_habbo set recibido_en = now() - interval '3 hours' where keko = 'Viejo'");
    const fFz = await fotoFz([{ sprite_id: 995003, cantidad: 2 }, { sprite_id: 995005, cantidad: 1 }, { sprite_id: 995009, cantidad: 1 },
      { sprite_id: 995017, cantidad: 1 }, { sprite_id: 995018, cantidad: 1 }, { sprite_id: 995019, cantidad: 1 }, { sprite_id: 995020, cantidad: 1 }]);
    assert.deepEqual(fFz.regresos.map((x) => x.sprite_id), [995005], 'lo real que volvio a la mano lo devuelve la foto');
    // La foto es de hace 20 min (lo de fz6 caduco despues) y Habbo trae de fz10 uno sin numero y el
    // LTD #77, que la app tiene en la mano (un LTD no cuenta como unidad sin numero).
    await negFz.crearCompra({ furni_id: await furniDeFz(sobraFz), cantidad: 1, precio_compra: 50, keko: 'Sol_Demo', numero_ltd: 77 });
    await sqlQFz("update public.inventario_habbo set recibido_en = now() - interval '20 minutes', "
      + "furnis = furnis || '[{\"sprite_id\": 995010, \"tipo\": \"suelo\", \"cantidad\": 2, \"ltds\": [77]}]'::jsonb where keko = 'Sol_Demo'");
    await evFz([{ tipo_evento: 'venta', id_externo: 'fz11_v', oferta_id: null, hotel: 'es', keko: 'Sol_Demo', sprite_id: 995011, tipo: 'suelo', precio: 70, numero_ltd: null, fecha: Date.now() }]);
    const ventasFz = async () => sqlQFz("select count(*)::int n, coalesce(sum(ganancia_cr), 0)::float g from public.v_compras where estado = 'vendido'");
    const totalFz = async () => (await sqlQFz('select count(*)::int n from public.compras'))[0].n;
    const ventasAntesFz = await ventasFz();
    const totalAntesFz = await totalFz();
    const esperadosFz = [...dragonFz.viejo, ...sofaFz.viejo, ...fusionFz.viejo, ...patitaFz.viejo, ...enManoFz.viejo, husoFz].sort((a, b) => a - b);

    // 1-revisar: no cambia nada y marca BORRAR solo los fantasmas.
    const planRFz = await correrFz('1-revisar.sql');
    assert.equal(await totalFz(), totalAntesFz, 'revisar no cambia nada');
    assert.deepEqual([planRFz[0].accion, planRFz[0].borrar], ['TOTAL', 7]);
    assert.deepEqual(idsFz(planRFz.filter((p) => p.accion === 'BORRAR').flatMap((p) => idsFz(p.lotes))), esperadosFz, 'solo los fantasmas');
    const noFz = planRFz.filter((p) => p.accion === 'NO SE TOCA');
    const porFz = (re) => noFz.filter((p) => re.test(p.motivo)).length;
    assert.deepEqual([porFz(/Caducó después/), porFz(/No hay otra copia/), porFz(/1 más en la mano/), porFz(/no envía su inventario/), porFz(/^Sin keko/), porFz(/hace 18\d min/),
      porFz(/^Sin huella/), porFz(/^Solo 1 se volvieron a registrar .* hay 2 caducadas/), noFz.length],
      [2, 3, 1, 1, 1, 1, 3, 1, 13], 'lo que no se toca: caduco despues de la foto (o menos de 15 min antes), LTD sin otra copia (o con todas caducadas), sobra en Habbo, keko manual, sin keko, foto vieja, sin huella (real fuera de la mano, «+ Compra», entrada de antes) y menos entradas que caducadas');

    // El aviso de la app (JS) da exactamente las mismas filas que el paso 1 (SQL).
    const [lotesFz, furnisFz, fotosFz] = (await Promise.all([
      fz.from('compras').select('id, keko, furni_id, cantidad, estado, numero_ltd, publicado_en, notas, fecha_compra'),
      fz.from('furnis').select('id, nombre, sprite_id, tipo'),
      fz.from('inventario_habbo').select('keko, recibido_en, furnis'),
    ])).map((r) => r.data);
    const filaFz = (p) => [p.accion, p.keko === null ? '(sin keko)' : p.keko, p.furni, p.caducadas, p.borrar, p.motivo.replace(/hace \d+ min/, 'hace N min'), idsFz(p.lotes).join(',')].join(' | ');
    const planJsFz = planFantasmas({ lotes: lotesFz, furnis: furnisFz, fotos: fotosFz });
    assert.deepEqual(planJsFz.map(filaFz).sort(), planRFz.slice(1).map(filaFz).sort(), 'el aviso y el paso 1 dan las mismas filas, con los mismos motivos');
    assert.ok(planJsFz.filter((f) => !f.fantasma).every((f) => f.unidades === 0 && f.lotes_fantasma.length === 0), 'lo que no es fantasma no suma en el aviso');
    const avisoFz = await negFz.fantasmas();
    assert.deepEqual([avisoFz.disponible, avisoFz.migracion21, avisoFz.unidades, avisoFz.lotes, avisoFz.kekos.slice().sort()], [true, true, 8, 7, ['Sol_Demo', 'Viejo']],
      'el aviso: los 7 de Sol_Demo y el de Viejo, aunque su inventario sea viejo (el paso 1 pedira uno nuevo)');
    assert.deepEqual(avisoFz.fantasmas.filter((f) => !f.inventario_reciente).map((f) => [f.keko, f.lotes_fantasma]), [['Viejo', viejoFz.viejo]]);
    const filaHusoFz = avisoFz.fantasmas.find((f) => f.lotes_fantasma.includes(husoFz));
    assert.deepEqual([filaHusoFz.furni_id, filaHusoFz.entradas_dias], [await furniDeFz(husoFz), [new Date(ayerFz.getTime() - 24 * H).toISOString().slice(0, 10)]],
      'la ventana sabe el furni y el dia de la «Entrada con costo»');

    // 2-limpiar: borra exactamente eso, con copia; ventas, Auditoria y lo demas igual.
    const limpioFz = await correrFz('2-limpiar.sql');
    assert.deepEqual(idsFz(limpioFz.filter((b) => b.accion === 'BORRADO').map((b) => b.lote)), esperadosFz);
    assert.match(limpioFz[0].furni, /Se borraron 7 unidades fantasma \(6 lotes\)/);
    assert.deepEqual([await totalFz(), (await sqlQFz('select count(*)::int n from public.compras where id = any($1)', [esperadosFz]))[0].n], [totalAntesFz - 6, 0]);
    assert.deepEqual(await ventasFz(), ventasAntesFz, 'las ventas y la ganancia realizada no cambian');
    const estadoFz = async (id) => ((await sqlQFz('select estado from public.compras where id = $1', [id]))[0] || {}).estado;
    assert.deepEqual(await Promise.all([tardeFz, margenFz, ltdSoloFz, sobraFz, viejoFz.viejo[0], dragonFz.nuevo[0], patitaFz.nuevo[0], bodegaFz.id, sinKekoFz.id, realFz, vigenteFz].map(estadoFz)),
      ['publicado', 'publicado', 'publicado', 'publicado', 'publicado', 'publicado', 'publicado', 'publicado', 'publicado', 'comprado', 'vendido'], 'lo demas sigue igual');
    assert.deepEqual((await negFz.auditoria('Sol_Demo')).filas.map((x) => [x.sprite_id, x.categoria]), [[995010, 'sobrante']], 'la Auditoria no cambia');
    assert.deepEqual(await sqlQFz("select has_table_privilege('anon', 'respaldo.fantasmas', 'select') a, has_table_privilege('authenticated', 'respaldo.fantasmas', 'select') b"),
      [{ a: false, b: false }], 'la copia no la ve la app ni la clave publica');
    assert.equal((await correrFz('1-revisar.sql'))[0].borrar, 0);
    assert.match((await correrFz('2-limpiar.sql'))[0].furni, /Se borraron 0 unidades/, 'otra vez no borra nada');
    assert.deepEqual((await negFz.fantasmas()).kekos, ['Viejo'], 'limpio Sol_Demo, el aviso solo sigue por el keko del inventario viejo');

    // Otra limpieza con un fantasma nuevo; 3-deshacer devuelve primero esa y luego la anterior, una vez cada una.
    const nuevoFz = await fantasmaFz('fz15', 995015);
    assert.deepEqual(idsFz((await correrFz('2-limpiar.sql')).filter((b) => b.accion === 'BORRADO').map((b) => b.lote)), nuevoFz.viejo);
    assert.deepEqual(idsFz((await correrFz('3-deshacer.sql')).map((x) => x.lote)), nuevoFz.viejo, 'primero la ultima limpieza');
    const restFz = await correrFz('3-deshacer.sql');
    assert.deepEqual(idsFz(restFz.map((x) => x.lote)), esperadosFz, 'luego la anterior');
    assert.deepEqual((await sqlQFz('select estado, count(*)::int n, sum(cantidad)::int u from public.compras where id = any($1) group by estado', [esperadosFz])),
      [{ estado: 'publicado', n: 6, u: 7 }]);
    assert.deepEqual(await correrFz('3-deshacer.sql'), [], 'ya no queda nada por restaurar');
    assert.equal((await correrFz('1-revisar.sql'))[0].borrar, 8);
    await fz.cerrar();
    ok('fantasmas de antes de la 1.10.0: el aviso de la app y el paso 1 del SQL Editor dan las mismas filas; revisar no cambia nada y usa el mismo plan que limpiar; solo borra lo caducado con huella que la foto reciente no explica (sin numero: una «Entrada con costo» de la Auditoria desde que caduco, por todas las unidades, y Habbo no tiene mas en la mano; LTD: otra copia buena), nunca lo real que aun no vuelve a la mano, lo arreglado con «+ Compra», lo que caduco despues de la foto, lo vigente, lo sin keko, los kekos manuales ni con foto vieja; las ventas y la Auditoria no cambian; la copia no la ve la app y deshacer los devuelve tal cual');

    // ── Modo demo: «Venta» y «Venta por asignar» pasan por la funcion real del Sniper ──
    const { crearDemo } = require('../backend/services/demo');
    const dirDemo = fs.mkdtempSync(path.join(os.tmpdir(), 'hbi-demo-'));
    // El demo elige furnis al azar: aqui, siempre la misma secuencia (si no, la prueba dependeria de la suerte).
    const azarReal = Math.random; let semillaD = 7;
    Math.random = () => { semillaD = (semillaD * 16807) % 2147483647; return semillaD / 2147483647; };
    const demoT = await crearDemo({ dirDatos: dirDemo });
    const conexDemo = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: demoT.cliente });
    await conexDemo.iniciar();
    const negDemo = crearServicioNegocio({ conexion: conexDemo, furnidata });
    await demoT.preparar({ negocio: negDemo, furnidata });
    await rechaza(demoT.simularEvento('venta'), /No hay nada publicado/);
    assert.equal((await demoT.simularEvento('compra')).procesados, 1);
    assert.equal((await demoT.simularEvento('publicar')).procesados, 1);
    let rDemo = await demoT.simularEvento('venta');
    assert.deepEqual([rDemo.procesados, rDemo.eventos[0].por_asignar, rDemo.eventos[0].keko], [1, false, 'KekoDemo']);
    rDemo = await demoT.simularEvento('venta-por-asignar');
    assert.deepEqual([rDemo.procesados, rDemo.eventos[0].por_asignar], [1, true]);
    assert.ok(['despues', 'sin_furni'].includes(rDemo.eventos[0].causa), 'una venta anterior a la publicacion, o de un furni sin registrar');
    assert.equal((await negDemo.ventasPorAsignar()).ventas.length, 1, 'y aparece en la bandeja');
    // «Regreso del Mercadillo»: pide algo publicado en KekoDemo; con eso, la oferta caduca y vuelve sola a Comprado.
    await rechaza(demoT.simularEvento('regreso'), /No hay nada publicado en KekoDemo/);
    await rechaza(demoT.simularEvento('mercadillo'), /Simula antes el «Inventario»/);
    await demoT.simularEvento('inventario');
    assert.equal((await demoT.simularEvento('compra')).procesados, 1);
    assert.equal((await demoT.simularEvento('publicar')).procesados, 1);
    rDemo = await demoT.simularEvento('regreso');
    const loteDemo = (await negDemo.listarCompras()).find((c) => c.id === rDemo.lote_id);
    assert.deepEqual([rDemo.keko, rDemo.regresos.length > 0, rDemo.regresos[0].keko, rDemo.regresos[0].causa], ['KekoDemo', true, 'KekoDemo', 'caducada']);
    assert.ok(!loteDemo || loteDemo.estado === 'comprado', 'el lote que caduco ya no esta publicado (volvio a Comprado o a su lote de origen)');
    // La foto del Mercadillo de KekoDemo: con lo publicado, una a otro precio y una de la mano que ya esta a la venta.
    for (const t of ['compra', 'publicar', 'compra', 'publicar', 'compra', 'inventario']) await demoT.simularEvento(t);
    rDemo = await demoT.simularEvento('mercadillo');
    const audDemo = await negDemo.auditoria('KekoDemo');
    const casosDemo = [...audDemo.filas.flatMap((x) => (x.mercado ? x.mercado.cajas : [])), ...audDemo.mercado.flatMap((x) => x.cajas), ...audDemo.aclarando].map((x) => x.caso);
    assert.deepEqual([rDemo.guardada, audDemo.mercadillo.errores, casosDemo.includes('precio_distinto'), casosDemo.includes('sin_publicar')], [true, 0, true, true], JSON.stringify(casosDemo));
    Math.random = azarReal;
    await demoT.cliente.cerrar();
    fs.rmSync(dirDemo, { recursive: true, force: true });
    ok('modo demo: «Venta» vende una unidad publicada del Sniper demo, «Venta por asignar» deja una en la bandeja y «Regreso del Mercadillo» hace caducar una oferta de KekoDemo, que vuelve sola a Comprado; «Foto del Mercadillo» deja diferencias que ver en la Auditoria, por las funciones reales del Sniper');

    // ── Base local (demo): una migracion que cambio despues de aplicarse se vuelve a correr ──
    const dirHuella = fs.mkdtempSync(path.join(os.tmpdir(), 'hbi-huella-'));
    const migsH = fs.readdirSync(path.join(__dirname, '..', 'supabase', 'migrations')).filter((x) => x.endsWith('.sql')).sort();
    const [primeraH, penultimaH, ultimaH] = [migsH[0], migsH[migsH.length - 2], migsH[migsH.length - 1]];
    const rehechas = async (b) => Object.fromEntries((await b.pg.query("select nombre, aplicada_en > timestamptz '2001-01-01' as r from _local.migraciones where nombre in ($1, $2, $3)",
      [primeraH, penultimaH, ultimaH])).rows.map((x) => [x.nombre, x.r]));
    let bh = await crearClienteLocal({ dir: dirHuella });
    await bh.pg.query("update _local.migraciones set aplicada_en = timestamptz '2000-01-01', huella = case when nombre = $1 then 'vieja' else huella end", [penultimaH]);
    await bh.cerrar();
    bh = await crearClienteLocal({ dir: dirHuella });
    assert.deepEqual(await rehechas(bh), { [primeraH]: false, [penultimaH]: true, [ultimaH]: true }, 'la que cambio se vuelve a correr, con todas las posteriores (en orden)');
    await bh.pg.query("update _local.migraciones set aplicada_en = timestamptz '2000-01-01', huella = null");
    await bh.cerrar();
    bh = await crearClienteLocal({ dir: dirHuella });
    assert.deepEqual(await rehechas(bh), { [primeraH]: false, [penultimaH]: false, [ultimaH]: true }, 'una base de antes de las huellas vuelve a correr solo la ultima');
    assert.equal((await bh.pg.query('select count(*)::int as n from _local.migraciones where huella is null')).rows[0].n, 0, 'y desde ahi todas tienen su huella');
    await bh.cerrar();
    fs.rmSync(dirHuella, { recursive: true, force: true });
    ok('base local del demo: una migracion que cambio despues de aplicarse se vuelve a correr junto con las posteriores; una base sin huellas vuelve a correr la ultima');

    // ── El resumen para el widget del iPhone (migracion 26, v2.3.0) ──
    // La base calcula en SQL lo que la app calcula en JavaScript. Se comparan con los mismos lotes y a
    // la misma hora, en varias fechas y zonas: si cambia una regla en un lado, esto falla.
    const wi = await crearClienteLocal();
    const uidWa = await wi.crearUsuario('wa@prueba.local', 'clave-wa');
    const uidWb = await wi.crearUsuario('wb@prueba.local', 'clave-wb');
    await wi.auth.signInWithPassword({ email: 'wa@prueba.local', password: 'clave-wa' });
    const conexWi = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: wi });
    await conexWi.iniciar();
    const negWi = crearServicioNegocio({ conexion: conexWi, furnidata: { estado: () => ({ disponible: false }), porSpriteId: () => null } });
    const anonWi = wi.comoAnon();
    const sqlWi = async (q, p = []) => (await wi.pg.query(q, p)).rows;
    const jsWi = {};
    for (const m of ['tablero', 'historial', 'caducidad', 'kekos']) jsWi[m] = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', m + '.js')).href);
    const tokenWi = async (uid, nombre) => {
      const token = 'hbw_' + crypto.randomBytes(32).toString('base64url');
      await sqlWi('insert into public.tokens_widget (propietario, nombre, hash, prefijo) values ($1, $2, $3, $4)', [uid, nombre, crypto.createHash('sha256').update(token).digest('hex'), token.slice(0, 12)]);
      return token;
    };
    const leeWi = (token, zona = 'America/Bogota') => anonWi.rpc('resumen_widget', { p_token: token, p_zona: zona });
    const enWi = async (uid, zona, ahora) => (await sqlWi('select public._resumen_widget($1, $2, $3) as r', [uid, zona, new Date(ahora).toISOString()]))[0].r;
    // El ejemplo del contrato que usa el widget: los mismos campos, en el mismo orden y del mismo tipo.
    const contratoWi = { v: 1, calculado_en: '2026-12-24T23:30:00Z', zona: 'America/Bogota', tasa: 50,
      capital: { total: 1, revisar: { costo: 1, unidades: 1, lotes: 1 }, mano: { costo: 1, unidades: 1, lotes: 1 }, publicado: { costo: 1, unidades: 1, lotes: 1 } },
      por_cobrar: { ganancia: 1, entraria: 1, margen: 0.2, lotes: 1 },
      realizado: Object.fromEntries(['hoy', 'ayer', 'd7', 'd30', 'mes', 'todo'].map((k) => [k, { ganancia: 1, margen: 0.2, ventas: 1, unidades: 1, variacion: ['hoy', 'ayer', 'todo'].includes(k) ? null : { tipo: 'sube', valor: 0.1 } }])),
      por_dia: [{ dia: '2026-11-25', ganancia: 1 }], historia: [{ dia: '2026-06-12', ganancia: 1 }], caducan_hoy: { ofertas: 1, unidades: 1, proxima_en: '2026-12-25T02:10:00Z' }, caducadas: { unidades: 0 }, por_asignar: 2,
      ultima_venta: { furni: 'Lámpara Dragón', ganancia: 1, unidades: 1, dia: '2026-12-24', en: '2026-12-24T22:55:00Z' }, snipers: [{ nombre: 'Sniper 1', ultimo_contacto: '2026-12-24T23:18:00Z' }],
      kekos: [{ nombre: 'KekoUno', origen: 'sniper', ultimo_contacto: '2026-12-24T23:18:00Z', en_mano: { unidades: 1, costo: 1 }, publicado: { unidades: 1, costo: 1 }, hoy: { ganancia: 1, ventas: 1 }, d7: { ganancia: 1, ventas: 1 }, d30: { ganancia: 1, ventas: 1 }, todo: { ganancia: 1, ventas: 1 } }] };
    const PUEDE_NULL = ['margen', 'variacion', 'valor', 'proxima_en', 'ultima_venta', 'en', 'ultimo_contacto'];
    const mismaForma = (x, y, donde = '') => {
      if (Array.isArray(y)) { assert.ok(Array.isArray(x), donde); x.forEach((z, i) => mismaForma(z, y[0], donde + '[' + i + ']')); return; }
      const clave = donde.split('.').pop();
      if (x === null) { assert.ok(PUEDE_NULL.includes(clave) || /^\.kekos\[\d+\]\.nombre$/.test(donde), donde + ' no puede ser null'); return; }
      if (y === null) assert.fail(donde + ' debe ser null');
      assert.equal(typeof x, typeof y, donde);
      if (typeof y === 'object') { assert.deepEqual(Object.keys(x), Object.keys(y), donde + ': los campos y su orden'); for (const k of Object.keys(y)) mismaForma(x[k], y[k], donde + '.' + k); return; }
      if (typeof y === 'string' && /Z$/.test(y)) assert.match(x, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, donde);
      if (clave === 'dia') assert.match(x, /^\d{4}-\d\d-\d\d$/, donde);
      if (clave === 'origen') assert.ok(['sniper', 'manual', 'sin'].includes(x), donde);
      if (clave === 'tipo') assert.ok(['sube', 'baja', 'igual', 'nuevo'].includes(x), donde);
    };

    // Una cuenta sin nada: el mismo objeto completo, en ceros y null.
    const tokWb = await tokenWi(uidWb, 'De B');
    const vacioWi = (await leeWi(tokWb)).data;
    mismaForma(vacioWi, contratoWi);
    assert.equal(vacioWi.por_dia.length, 30);
    const sinVentasWi = { ganancia: 0, margen: null, ventas: 0, unidades: 0, variacion: null };
    assert.deepEqual([vacioWi.tasa, vacioWi.capital.total, vacioWi.por_cobrar, vacioWi.realizado, vacioWi.caducan_hoy, vacioWi.caducadas, vacioWi.por_asignar, vacioWi.ultima_venta, vacioWi.snipers, vacioWi.kekos, vacioWi.historia],
      [50, 0, { ganancia: 0, entraria: 0, margen: null, lotes: 0 }, { hoy: sinVentasWi, ayer: sinVentasWi, d7: sinVentasWi, d30: sinVentasWi, mes: sinVentasWi, todo: sinVentasWi }, { ofertas: 0, unidades: 0, proxima_en: null }, { unidades: 0 }, 0, null, [], [], []]);

    // Dos usuarios con lotes al azar (siempre los mismos): los del otro no pueden colarse.
    await negWi.fijarTasa(62.5);
    await sqlWi("insert into public.config (propietario, clave, valor) values ($1, 'tasa_lingo', '70')", [uidWb]);
    const tkSn = (await negWi.crearToken('Sniper 1')).token;
    const tkSn2 = await negWi.crearToken('Sniper viejo');
    await negWi.crearToken('Sniper nuevo');
    await sqlWi("update public.tokens_sniper set keko = 'K-Sniper', ultimo_uso = '2026-12-24T23:18:00.700Z' where nombre = 'Sniper 1'");
    await sqlWi("update public.tokens_sniper set keko = 'Revocado', revocado = true where id = $1", [tkSn2.id]);
    await sqlWi("insert into public.tokens_sniper (propietario, nombre, hash, prefijo, keko) values ($1, 'Sniper de B', 'hb', 'hbi_b', 'Bodega')", [uidWb]);
    await sqlWi("insert into public.tokens_sniper (propietario, nombre, hash, prefijo, keko, ultimo_uso) values ($1, 'El mismo keko', 'hb2', 'hbi_c', 'K-Sniper', '2026-12-24T23:29:30Z')", [uidWb]);
    await sqlWi("insert into public.inventario_habbo (propietario, keko, furnis) values ($1, 'SoloFoto', '[]'), ($1, 'K-SNIPER', '[]'), ($2, 'Desconocido', '[]')", [uidWa, uidWb]);
    // Dos tokens vivos y uno revocado del mismo keko: cuenta el uso mas reciente de los vivos.
    await sqlWi("insert into public.tokens_sniper (propietario, nombre, hash, prefijo, keko, ultimo_uso, revocado) values ($1, 'Otro VPS', 'h2', 'hbi_2', 'k-sniper', '2026-12-24T23:21:00Z', false), ($1, 'Roto', 'h3', 'hbi_3', 'K-Sniper', '2026-12-24T23:29:00Z', true)", [uidWa]);
    await sqlWi("insert into public.kekos (propietario, nombre) values ($1, 'Bodega'), ($1, 'SinNada'), ($1, 'k-SNIPER'), ($2, 'De B')", [uidWa, uidWb]);
    let semilla = 20261224;
    const azar = () => { semilla = (semilla + 0x6D2B79F5) | 0; let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const de = (xs) => xs[Math.floor(azar() * xs.length)];
    const AHORA_WI = Date.UTC(2026, 11, 24, 23, 30);
    const isoWi = (t) => new Date(t).toISOString();
    const KEKOS_WI = ['k-sniper', ' K-Sniper ', 'SoloFoto', 'REVOCADO', 'Bodega', 'Desconocido', null];
    const loteWi = async (uid, furni, x) => {
      const c = { propietario: uid, furni_id: furni, cantidad: 1, moneda_compra: 'creditos', precio_compra: 10, ...x };
      const ks = Object.keys(c);
      return (await sqlWi(`insert into public.compras (${ks.join(', ')}) values (${ks.map((_, i) => '$' + (i + 1)).join(', ')}) returning id`, ks.map((k) => c[k])))[0].id;
    };
    for (const uid of [uidWa, uidWb]) {
      const furnis = [];
      for (let i = 0; i < 6; i++) furnis.push((await sqlWi('insert into public.furnis (propietario, nombre) values ($1, $2) returning id', [uid, (uid === uidWa ? 'Furni ' : 'Ajeno ') + i]))[0].id);
      for (let i = 0; i < 260; i++) {
        const estado = de(['comprado', 'publicado', 'vendido', 'vendido', 'vendido']);
        const x = { estado, cantidad: 1 + Math.floor(azar() * 4), moneda_compra: de(['creditos', 'creditos', 'lingos']), keko: de(KEKOS_WI) };
        x.precio_compra = x.moneda_compra === 'lingos' ? Math.round(azar() * 900) / 100 : de([0, Math.round(azar() * 400), Math.round(azar() * 40000) / 100]);
        if (estado === 'comprado') x.pendiente = azar() < 0.3;
        if (estado === 'publicado') Object.assign(x, { moneda_lista: de(['creditos', 'creditos', 'creditos', 'lingos']), precio_lista: 1 + Math.floor(azar() * 600), publicado_por: de(['sniper', 'sniper', 'manual', null]),
          publicado_en: azar() < 0.05 ? null : isoWi(AHORA_WI - Math.floor(azar() * 200 * H)) });
        if (estado === 'vendido') {
          const t = Date.UTC(2026, 9, 1) + Math.floor(azar() * 182 * 24) * H + Math.floor(azar() * 3600) * 1000;
          const modo = azar();
          Object.assign(x, { moneda_venta: de(['creditos', 'creditos', 'lingos']), precio_venta: Math.round(azar() * 500), fecha_venta: isoWi(t).slice(0, 10) });
          if (modo < 0.6) Object.assign(x, { vendido_en: isoWi(t), vendido_por: de(['sniper', 'manual']) });
          else if (modo > 0.95) Object.assign(x, { fecha_venta: null, fuente: 'excel' });
          if (x.moneda_venta === 'creditos' && azar() < 0.7) x.comision_venta = Math.floor(azar() * 9);
        }
        await loteWi(uid, de(furnis), x);
      }
      // Los bordes: caduca en este instante, en 24 h justas y un milisegundo a cada lado.
      for (const falta of [0, 1, -1, 24 * H, 24 * H - 1]) await loteWi(uid, furnis[0], { estado: 'publicado', cantidad: 3, moneda_lista: 'creditos', precio_lista: 50, publicado_por: 'sniper', keko: 'K-Sniper', publicado_en: isoWi(AHORA_WI + falta - 168 * H) });
      await loteWi(uid, furnis[0], { estado: 'publicado', cantidad: 2, moneda_lista: 'creditos', precio_lista: 50, publicado_por: 'sniper', keko: 'K-Sniper', publicado_en: null });
      // El ultimo dia, una venta con hora y otra sin ella (la de la hora va primero).
      await loteWi(uid, furnis[2], { estado: 'vendido', moneda_venta: 'creditos', precio_venta: 77, fecha_venta: '2027-04-03', vendido_en: '2027-04-03T15:00:00Z', vendido_por: 'sniper', keko: 'K-Sniper' });
      await loteWi(uid, furnis[3], { estado: 'vendido', moneda_venta: 'creditos', precio_venta: 88, fecha_venta: '2027-04-03', keko: 'Bodega' });
      // Ventas de hoy (24-12 en Bogota) repartidas entre kekos.
      for (const [i, k] of ['K-Sniper', 'k-sniper', 'Bodega', 'SoloFoto', 'Borrado'].entries()) await loteWi(uid, furnis[5], { estado: 'vendido', cantidad: i + 1, moneda_venta: 'creditos', precio_venta: 30 + 7 * i, fecha_venta: '2026-12-24', vendido_en: isoWi(Date.UTC(2026, 11, 24, 14 + i)), vendido_por: 'sniper', keko: k });
      // Un keko manual que se borro: sus ventas conservan el nombre. Con ventas recientes o viejas, y uno con solo «por revisar».
      for (const [k, dia] of [['Borrado', '2026-12-20'], ['BORRADO', '2026-12-21'], ['Borrado hace mucho', '2026-01-05']]) await loteWi(uid, furnis[4], { estado: 'vendido', moneda_venta: 'creditos', precio_venta: 40, fecha_venta: dia, keko: k });
      await loteWi(uid, furnis[4], { estado: 'comprado', pendiente: true, keko: 'Solo por revisar' });
      await loteWi(uid, furnis[4], { estado: 'comprado', cantidad: 3, keko: 'Solo en mano' });
      await loteWi(uid, furnis[4], { estado: 'publicado', cantidad: 2, moneda_lista: 'creditos', precio_lista: 60, publicado_por: 'manual', publicado_en: isoWi(AHORA_WI - H), keko: 'Solo publicado' });
      // Vendido justo antes y justo despues de la medianoche de Bogota.
      for (const s of [-1, 0]) await loteWi(uid, furnis[1], { estado: 'vendido', moneda_venta: 'creditos', precio_venta: 111, fecha_venta: '2026-12-24', vendido_en: isoWi(Date.UTC(2026, 11, 24, 5) + s * 1000), vendido_por: 'sniper' });
      for (const [i, estado] of ['pendiente', 'pendiente', 'aplicada', 'descartada'].entries()) {
        await sqlWi("insert into public.ventas_por_asignar (propietario, id_externo, keko, precio, vendido_en, causa, motivo, estado) values ($1, $2, 'K-Sniper', 100, '2026-12-24T23:00:00Z', 'sin_furni', 'm', $3)", [uid, 'ven_' + i, estado]);
      }
    }
    const datosWi = async () => {
      const compras = (await wi.from('v_compras').select('*').order('id')).data;
      const porAsignar = await negWi.ventasPorAsignar();
      const kekos = (await wi.rpc('listar_kekos', {})).data;
      return { compras, porAsignar, kekos, sniper: jsWi.kekos.clavesSniper(kekos), tokens: await negWi.listarTokens() };
    };
    // Los kekos: los de listar_kekos (la app) y ademas los que solo estan en los lotes, si aportan a las sumas.
    const kekosDeLaApp = (d, filas, ahora) => {
      const { tablero: tb, historial: hi, kekos: ke } = jsWi;
      const { bloques } = ke.agruparPorKeko(d.compras, d.kekos, (l) => l.keko);
      const deClave = new Map(bloques.map((b) => [b.keko.clave, b]));
      const uno = (clave, nombre, origen) => {
        const cap = tb.capital(deClave.has(clave) ? deClave.get(clave).items : []);
        const h = hi.metricas(hi.filtrar(filas, { rango: 'hoy', kekos: [clave] }, ahora)), t = tb.realizado(filas, '30', clave, ahora), s7 = tb.realizado(filas, '7', clave, ahora), t0 = tb.realizado(filas, 'todo', clave, ahora);
        const usos = d.tokens.filter((x) => !x.revocado && x.ultimo_uso && clave && ke.claveKeko(x.keko) === clave).map((x) => Date.parse(x.ultimo_uso));
        return { nombre, origen, ultimo_contacto: usos.length ? new Date(Math.floor(Math.max(...usos) / 1000) * 1000).toISOString().replace('.000Z', 'Z') : null,
          en_mano: { unidades: cap.mano.unidades, costo: cap.mano.costo }, publicado: { unidades: cap.publicado.unidades, costo: cap.publicado.costo },
          hoy: { ganancia: h.ganancia, ventas: h.ventas }, d7: { ganancia: s7.ganancia, ventas: s7.ventas }, d30: { ganancia: t.ganancia, ventas: t.ventas }, todo: { ganancia: t0.ganancia, ventas: t0.ventas } };
      };
      const vistos = new Map();
      for (const k of d.kekos) if (!vistos.has(ke.claveKeko(k.nombre))) vistos.set(ke.claveKeko(k.nombre), uno(ke.claveKeko(k.nombre), k.nombre, k.origen));
      for (const b of bloques) if (b.keko.clave && !vistos.has(b.keko.clave)) {
        const x = uno(b.keko.clave, b.keko.nombre, 'manual');
        if (x.en_mano.unidades || x.publicado.unidades || x.d30.ventas) vistos.set(b.keko.clave, x);
      }
      const orden = [...vistos].sort((a, b) => (a[1].origen === 'sniper' ? 0 : 1) - (b[1].origen === 'sniper' ? 0 : 1) || (a[0] < b[0] ? -1 : 1)).map((x) => x[1]);
      return orden.concat(deClave.has('') ? [uno('', null, 'sin')] : []);
    };
    // La historia en tramos iguales, hecha aparte: lo que no tiene dia, en el primero; lo posterior a hoy, en el ultimo.
    const historiaDeLaApp = (filas, ahora) => {
      const { historial: hi } = jsWi; const hoy = hi.hoyDe(ahora), ventas = filas.filter((x) => x.tipo === 'lote'), dias = ventas.map((x) => x.dia).filter(Boolean).sort();
      if (!ventas.length) return [];
      const desde = dias.length && dias[0] < hoy ? dias[0] : hoy, tramos = []; let largo = 1;
      const hasta = (n) => { const xs = []; for (let d = desde; d <= hoy; d = hi.sumarDias(d, n)) xs.push(d); return xs; };
      while (hasta(largo).length > 60) largo++;
      for (const dia of hasta(largo)) tramos.push({ dia, ganancia: 0 });
      for (const v of ventas) tramos.filter((t, i) => !i || (v.dia && t.dia <= v.dia)).pop().ganancia += v.ganancia;
      return tramos;
    };
    const deLaApp = (d, zona, ahora) => {
      const { tablero: tb, historial: hi, caducidad: ca } = jsWi;
      const filas = hi.filasHistorial(d.compras, d.porAsignar.ventas, []);
      const hoy = hi.hoyDe(ahora), ayer = hi.sumarDias(hoy, -1);
      const cifras = (m, variacion) => ({ ganancia: m.ganancia, margen: m.margen, ventas: m.ventas, unidades: m.unidades, variacion });
      const del = (p) => { const r = tb.realizado(filas, p, 'todos', ahora); return cifras(r, tb.variacion(r, r.anterior)); };
      const c = tb.capital(d.compras), pc = tb.porCobrar(d.compras);
      const parte = (x) => ({ costo: x.costo, unidades: x.unidades, lotes: x.lotes });
      const avisos = Object.fromEntries(tb.atencion({ compras: d.compras, porAsignar: d.porAsignar, sniper: d.sniper }, 'todos', ahora).map((a) => [a.tipo, a]));
      const hoyCad = d.compras.filter((l) => { const r = ca.restante(l, ahora); return ca.delSniper(l) && ca.sigueCaducidad(l, d.sniper) && r !== null && r > 0 && r < 24 * H; });
      const u = hi.ordenar(filas.filter((x) => x.tipo === 'lote' && x.dia), 'fecha')[0];
      const seg = (t) => new Date(Math.floor(t / 1000) * 1000).toISOString().replace('.000Z', 'Z');
      return { v: 1, calculado_en: seg(ahora), zona, tasa: d.compras[0].tasa,
        capital: { total: c.total.costo, revisar: parte(c.revisar), mano: parte(c.mano), publicado: parte(c.publicado) },
        por_cobrar: { ganancia: pc.ganancia, entraria: pc.entraria, margen: pc.costo ? pc.margen : null, lotes: pc.lotes },
        realizado: { hoy: cifras(hi.metricas(hi.filtrar(filas, { rango: 'hoy' }, ahora)), null), ayer: cifras(hi.metricas(hi.filtrar(filas, { rango: 'propio', desde: ayer, hasta: ayer }, ahora)), null), d7: del('7'), d30: del('30'), mes: del('mes'), todo: del('todo') },
        por_dia: tb.serieRendimiento(filas, '30', 'todos', ahora).puntos.map((p) => ({ dia: p.clave, ganancia: p.ganancia })),
        historia: historiaDeLaApp(filas, ahora),
        caducan_hoy: { ofertas: avisos.caducan_hoy ? avisos.caducan_hoy.n : 0, unidades: hoyCad.reduce((s, l) => s + l.cantidad, 0), proxima_en: avisos.caducan_hoy ? seg(ca.vence(avisos.caducan_hoy.proxima.lote)) : null },
        caducadas: { unidades: avisos.caducadas ? avisos.caducadas.n : 0 }, por_asignar: avisos.por_asignar ? avisos.por_asignar.n : 0,
        ultima_venta: u ? { furni: u.nombre, ganancia: u.ganancia, unidades: u.cantidad, dia: u.dia, en: u.conHora ? seg(u.momento) : null } : null,
        snipers: d.tokens.filter((t) => !t.revocado).sort((a, b) => a.id - b.id).map((t) => ({ nombre: t.nombre, ultimo_contacto: t.ultimo_uso ? seg(Date.parse(t.ultimo_uso)) : null })),
        kekos: kekosDeLaApp(d, filas, ahora) };
    };
    // Las sumas de los kekos dan los totales (lo que se pidio para el widget).
    const sumanWi = (r, donde) => {
      const suma = (f) => r.kekos.reduce((s, k) => s + f(k), 0);
      for (const [que, a, b] of [['en mano', suma((k) => k.en_mano.costo), r.capital.mano.costo], ['en mano (und)', suma((k) => k.en_mano.unidades), r.capital.mano.unidades],
        ['publicado', suma((k) => k.publicado.costo), r.capital.publicado.costo], ['publicado (und)', suma((k) => k.publicado.unidades), r.capital.publicado.unidades],
        ['hoy', suma((k) => k.hoy.ganancia), r.realizado.hoy.ganancia], ['ventas de hoy', suma((k) => k.hoy.ventas), r.realizado.hoy.ventas],
        ['7 dias', suma((k) => k.d7.ganancia), r.realizado.d7.ganancia], ['ventas de 7 dias', suma((k) => k.d7.ventas), r.realizado.d7.ventas],
        ['30 dias', suma((k) => k.d30.ganancia), r.realizado.d30.ganancia], ['ventas de 30 dias', suma((k) => k.d30.ventas), r.realizado.d30.ventas]]) {
        assert.ok(Math.abs(a - b) < 1e-4, `${donde}: los kekos suman ${a} en «${que}» y el total es ${b}`);
      }
    };
    const iguales = (x, y, donde) => {
      // Un keko escrito de varias formas es la misma cuenta: listar_kekos no fija cual sale primero.
      if (typeof y === 'string' && typeof x === 'string' && /\.kekos\.\d+\.nombre$/.test(donde)) { assert.equal(x.toLowerCase(), y.toLowerCase(), donde); return; }
      if (typeof y === 'number') { assert.equal(typeof x, 'number', donde); assert.ok(Math.abs(x - y) < 2e-6, `${donde}: la base ${x}, la app ${y}`); return; }
      if (y === null || typeof y !== 'object') { assert.equal(x, y, donde); return; }
      assert.ok(x !== null, donde + ': null en la base');
      assert.deepEqual(Object.keys(x), Object.keys(y), donde);
      for (const k of Object.keys(y)) iguales(x[k], y[k], donde + '.' + k);
    };
    const CASOS_WI = [['America/Bogota', AHORA_WI], ['America/Bogota', Date.UTC(2026, 11, 24, 4, 59, 59)], ['America/Bogota', Date.UTC(2026, 11, 24, 5)], ['America/Bogota', Date.UTC(2027, 0, 1, 3)],
      ['America/Bogota', Date.UTC(2027, 2, 31, 15)], ['America/Bogota', Date.UTC(2027, 0, 1, 12)], ['Europe/Madrid', Date.UTC(2027, 2, 28, 22, 30)], ['Pacific/Kiritimati', AHORA_WI], ['UTC', AHORA_WI]];
    // Sumada como la guarda el JSON, sin los redondeos de JavaScript.
    const exactaWi = async (r) => (await sqlWi("select (select coalesce(sum((x ->> 'ganancia')::numeric), 0) from json_array_elements($1::json -> 'historia') x) = ($1::json #>> '{realizado,todo,ganancia}')::numeric as ok", [JSON.stringify(r)]))[0].ok;
    const zonaAntes = process.env.TZ;
    const vistoWi = new Set();
    let muestraWi = null;
    const dWi = await datosWi();
    assert.ok(dWi.compras.length > 260 && dWi.compras.every((l) => !/^Ajeno/.test(l.nombre)));
    try {
      for (const [zona, ahora] of CASOS_WI) {
        process.env.TZ = zona;   // la app usa el reloj de la computadora: aqui, el de esa zona
        assert.equal(new Date(ahora).getHours(), Number(new Intl.DateTimeFormat('en-GB', { timeZone: zona, hour: '2-digit', hourCycle: 'h23' }).format(ahora)), 'la prueba corre en ' + zona);
        const base = await enWi(uidWa, zona, ahora);
        mismaForma(base, contratoWi);
        iguales(base, deLaApp(dWi, zona, ahora), zona + ' ' + isoWi(ahora));
        sumanWi(base, zona + ' ' + isoWi(ahora));
        if (!muestraWi) muestraWi = base;
        for (const k of ['d7', 'd30', 'mes']) if (base.realizado[k].variacion) vistoWi.add(base.realizado[k].variacion.tipo);
        assert.ok(Math.abs(base.por_dia.reduce((s, x) => s + x.ganancia, 0) - base.realizado.d30.ganancia) < 1e-4, 'los 30 dias suman la ganancia de 30 dias');
        const pasos = base.historia.slice(1).map((x, i) => (Date.parse(x.dia) - Date.parse(base.historia[i].dia)) / 86400000);
        assert.ok(base.historia.length > 50 && base.historia.length <= 60 && new Set(pasos).size === 1, 'la historia: ' + base.historia.length + ' tramos iguales');
        assert.equal(base.historia[0].dia, '2026-01-05', 'desde la primera venta con fecha'); assert.ok(await exactaWi(base), 'la historia suma exactamente todo');
        assert.deepEqual([base.por_dia[29].ganancia, base.por_dia[28].ganancia], [base.realizado.hoy.ganancia, base.realizado.ayer.ganancia], 'los dos ultimos son ayer y hoy');
      }
    } finally { if (zonaAntes === undefined) delete process.env.TZ; else process.env.TZ = zonaAntes; }
    // Que la comparacion no sea de ceros: en la muestra hay de todo.
    assert.ok(muestraWi.realizado.hoy.ventas && muestraWi.realizado.ayer.ventas && muestraWi.caducan_hoy.ofertas && muestraWi.caducadas.unidades && muestraWi.capital.revisar.lotes, JSON.stringify(muestraWi).slice(0, 900));
    assert.ok(vistoWi.has('sube') && vistoWi.has('baja'));
    assert.deepEqual([muestraWi.tasa, muestraWi.por_asignar, muestraWi.snipers], [62.5, 2, [{ nombre: 'Sniper 1', ultimo_contacto: '2026-12-24T23:18:00Z' }, { nombre: 'Sniper nuevo', ultimo_contacto: null }, { nombre: 'Otro VPS', ultimo_contacto: '2026-12-24T23:21:00Z' }]], 'su tasa, sus pendientes y sus tokens vivos (nada del otro usuario)');
    // Los kekos: cada cuenta una vez (K-Sniper esta escrito de cuatro formas), los que estan en cero, el que
    // se borro solo si aporta algo, y nada de los del otro usuario.
    assert.deepEqual(muestraWi.kekos.map((k) => [k.nombre && k.nombre.toLowerCase(), k.origen, k.ultimo_contacto]), [
      ['k-sniper', 'sniper', '2026-12-24T23:21:00Z'], ['revocado', 'sniper', null], ['solofoto', 'sniper', null],
      ['bodega', 'manual', null], ['borrado', 'manual', null], ['desconocido', 'manual', null], ['sinnada', 'manual', null], ['solo en mano', 'manual', null], ['solo publicado', 'manual', null], [null, 'sin', null]]);
    assert.deepEqual(muestraWi.kekos.find((k) => k.nombre === 'SinNada'), { nombre: 'SinNada', origen: 'manual', ultimo_contacto: null, en_mano: { unidades: 0, costo: 0 }, publicado: { unidades: 0, costo: 0 }, hoy: { ganancia: 0, ventas: 0 }, d7: { ganancia: 0, ventas: 0 }, d30: { ganancia: 0, ventas: 0 }, todo: { ganancia: 0, ventas: 0 } });
    assert.ok(muestraWi.kekos.filter((k) => k.hoy.ventas).length >= 3 && muestraWi.kekos.filter((k) => k.en_mano.unidades).length >= 6, 'la muestra reparte entre varios kekos');
    assert.equal((await enWi(uidWa, 'America/Bogota', Date.UTC(2027, 3, 1))).kekos.some((k) => /^borrado$/i.test(k.nombre)), false, 'el borrado se va cuando sus ventas pasan de 30 dias');
    // Los casos de la historia: sin ventas, solo sin fecha, un dia, 60 dias justos, 61, un dia posterior a hoy y una tasa con muchos decimales.
    const uidHw = await wi.crearUsuario('wh@prueba.local', 'clave-wh');
    const furniHw = (await sqlWi('insert into public.furnis (propietario, nombre) values ($1, $2) returning id', [uidHw, 'De la historia']))[0].id;
    const ventaHw = (dia, x) => loteWi(uidHw, furniHw, { estado: 'vendido', moneda_venta: 'creditos', precio_venta: 15, fecha_venta: dia, ...x });
    const historiaHw = async () => { const r = await enWi(uidHw, 'America/Bogota', AHORA_WI); mismaForma(r, contratoWi); assert.ok(await exactaWi(r), JSON.stringify(r.historia).slice(0, 200)); return r; };
    assert.deepEqual((await historiaHw()).historia, []);
    await ventaHw(null, { fuente: 'excel' });
    assert.deepEqual((await historiaHw()).historia, [{ dia: '2026-12-24', ganancia: 5 }], 'solo del Excel: un tramo');
    await ventaHw('2026-12-24', { precio_venta: 17 });
    assert.deepEqual((await historiaHw()).historia, [{ dia: '2026-12-24', ganancia: 12 }]);
    await ventaHw('2026-10-26', { precio_venta: 7 });
    let rHw = (await historiaHw()).historia;
    assert.deepEqual([rHw.length, rHw[0], rHw[1], rHw[59]], [60, { dia: '2026-10-26', ganancia: 2 }, { dia: '2026-10-27', ganancia: 0 }, { dia: '2026-12-24', ganancia: 7 }], '60 dias: uno por tramo; lo sin fecha y las perdidas, en el primero');
    await ventaHw('2026-10-25', { precio_venta: 10 });
    await ventaHw('2026-12-26', { precio_venta: 11 });
    rHw = await historiaHw();
    assert.deepEqual([rHw.historia.length, rHw.historia[0], rHw.historia[1].dia, rHw.historia[30]], [31, { dia: '2026-10-25', ganancia: 2 }, '2026-10-27', { dia: '2026-12-24', ganancia: 8 }], '61 dias: de dos en dos, y lo posterior a hoy en el ultimo');
    assert.deepEqual(rHw.realizado.todo, { ganancia: 10, margen: 0.2, ventas: 5, unidades: 5, variacion: null }); assert.deepEqual(rHw.kekos.map((k) => [k.hoy, k.d7, k.d30, k.todo]), [[{ ganancia: 7, ventas: 1 }, { ganancia: 7, ventas: 1 }, { ganancia: 7, ventas: 1 }, { ganancia: 10, ventas: 5 }]]);
    await sqlWi("insert into public.config (propietario, clave, valor) values ($1, 'tasa_lingo', '47.333333333')", [uidHw]);
    for (const d of ['2026-01-03', '2026-02-09', '2026-05-17', '2026-08-30', '2026-11-11']) await ventaHw(d, { moneda_venta: 'lingos', precio_venta: 1.337, moneda_compra: 'lingos', precio_compra: 0.111 });
    await historiaHw();
    await sqlWi('delete from auth.users where id = $1', [uidHw]);
    // Lo que ya mandaba la 26 sale igual, campo por campo.
    const leeMig = (f) => fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', f), 'utf8');
    const sinNuevos = (r) => { const x = JSON.parse(JSON.stringify(r)); delete x.realizado.todo; delete x.historia; for (const k of x.kekos) { delete k.d7; delete k.todo; } return JSON.stringify(x); };
    const conLa27 = []; for (const [zona, ahora] of CASOS_WI) conLa27.push(await enWi(uidWa, zona, ahora));
    await wi.pg.exec(leeMig('20261022000000_resumen_widget.sql'));
    for (const [i, [zona, ahora]] of CASOS_WI.entries()) assert.equal(JSON.stringify(await enWi(uidWa, zona, ahora)), sinNuevos(conLa27[i]), 'la 26 y la 27, iguales en lo que ya habia: ' + zona);
    await wi.pg.exec(leeMig('20261023000000_periodos_widget.sql'));
    assert.deepEqual(await enWi(uidWa, ...CASOS_WI[0]), conLa27[0]);
    ok('widget, periodos (migracion 27): «todo» y cada keko en 7 dias y en todo, iguales al Resumen; la historia va desde la primera venta hasta hoy en tramos iguales (60 como mucho) y suma exactamente «todo», tambien con ventas sin fecha, posteriores a hoy o con muchos decimales; lo que ya mandaba la 26 no cambia');
    // La variacion, con los bordes de tablero.js (ceros que se redondean, casi igual, perdidas).
    for (const [a, b] of [[0, 0], [0.4, -0.4], [0.5, 0], [-0.5, 0], [-0.6, 0.2], [10, 0], [-10, 0], [10, -0.5], [-3, -0.5], [0, 10], [0, -10], [100, 100.04], [100, 100.06], [100.06, 100], [5, -10], [-10, -5], [-5, -10], [null, 5], [5, null], [1 / 3, 7]]) {
      const base = (await sqlWi('select public._variacion_widget($1, $2) as r', [a, b]))[0].r;
      const app = a === null ? null : jsWi.tablero.variacion({ ganancia: a }, b === null ? null : { ganancia: b });
      iguales({ x: base }, { x: app }, `variacion ${a} / ${b}`);
    }
    ok(`widget: el resumen de la base da lo mismo que el JavaScript de la app con ${dWi.compras.length} lotes en ${CASOS_WI.length} fechas y zonas (fin de mes, año nuevo, cambio de hora, medianoche); los campos del contrato en su orden, tambien en una cuenta vacia; los kekos de listar_kekos y sus sumas iguales a los totales; nada de otro usuario`);

    // El token: solo lee, solo lo suyo, y no se cruza con los de los Snipers.
    const tokWa = await tokenWi(uidWa, 'iPhone');
    const huellaWi = async () => {
      const tablas = (await sqlWi("select tablename as t from pg_tables where schemaname = 'public' order by 1")).map((x) => x.t);
      const h2 = {};
      for (const t of tablas) h2[t] = (await sqlWi(`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from public.${t} x`))[0].h;
      return h2;
    };
    const antesWi = await huellaWi();
    const usoDeB = (await sqlWi("select ultimo_uso from public.tokens_widget where nombre = 'De B'"))[0].ultimo_uso;
    const vivoWi = await leeWi(tokWa);
    assert.equal(vivoWi.error, null, JSON.stringify(vivoWi.error));
    mismaForma(vivoWi.data, contratoWi);
    assert.deepEqual(vivoWi.data, await enWi(uidWa, 'America/Bogota', Date.parse(vivoWi.data.calculado_en)), 'lo que ve el widget es ese calculo, ahora');
    // El script real contra esta base: cada boton muestra su cifra y su frase.
    const deEsteEquipo = (await leeWi(tokWa, Intl.DateTimeFormat().resolvedOptions().timeZone)).data; const idWi = 'habbo-inventario-publico.', memWi = new Map(), llWi = { [idWi + 'url']: 'https://proyectodeprueba.supabase.co', [idWi + 'clave']: 'sb_publishable_x', [idWi + 'token']: tokWa };
    for (const [boton, clave] of [['periodo:hoy', 'hoy'], ['periodo:d7', 'd7'], ['periodo:d30', 'd30'], ['periodo:todo', 'todo']]) {
      const m = await require('./widget/simulador').simular(path.join(__dirname, 'widget', 'HabboInventario.js'), { llavero: llWi, tamaño: 'large', toque: boton, archivos: memWi,
        red: async (q) => { if (!q.url.includes('supabase.co')) return { sinRed: true }; const x = await anonWi.rpc('resumen_widget', JSON.parse(q.body)); return x.error ? { estado: 400, json: x.error } : { estado: 200, json: x.data }; } });
      const t = m.textos(m.widget), v = deEsteEquipo.realizado[clave], n = Math.round(Math.abs(v.ganancia)).toLocaleString('es-CO', { useGrouping: 'always' });
      assert.ok(t.includes((Math.round(v.ganancia) > 0 ? '+' : Math.round(v.ganancia) < 0 ? '−' : '') + n) && t.some((x) => x.startsWith(v.ventas ? v.ventas.toLocaleString('es-CO', { useGrouping: 'always' }) + (v.ventas === 1 ? ' venta' : ' ventas') : 'Sin ventas')), clave + ': ' + t.join(' | '));
      assert.deepEqual(m.botones(m.widget).filter((x) => x.marcado).map((x) => x.id), [boton]);
    }
    const despuesWi = await huellaWi();
    assert.deepEqual(Object.keys(antesWi).filter((t) => antesWi[t] !== despuesWi[t]), ['tokens_widget'], 'no escribe en ninguna otra tabla');
    assert.deepEqual((await sqlWi('select nombre, ultimo_uso is not null as usado from public.tokens_widget order by id')), [{ nombre: 'De B', usado: true }, { nombre: 'iPhone', usado: true }]);
    assert.equal((await sqlWi("select ultimo_uso from public.tokens_widget where nombre = 'De B'"))[0].ultimo_uso, usoDeB, 'el uso se anota solo en el token que leyo');
    assert.equal((await leeWi(tokWb)).data.capital.total === vivoWi.data.capital.total, false, 'cada token, lo de su dueño');
    const errWi = async (promesa) => { const e = (await promesa).error; return e && [e.code, e.message]; };
    const E401 = ['PT401', 'El token del widget no es válido o fue revocado.'];
    const E400 = ['PT400', 'La zona horaria no es válida: usa un nombre como America/Bogota.'];
    for (const malo of ['', null, 'hbw_no_existe', tkSn, tokWa + ' ', tokWa.toUpperCase()]) assert.deepEqual(await errWi(leeWi(malo)), E401, String(malo).slice(0, 5));
    assert.deepEqual(await errWi(anonWi.rpc('resumen_widget', {})), E401, 'sin datos: 401, no «no existe»');
    assert.deepEqual(await errWi(leeWi('hbw_no_existe', 'mala')), E401, 'primero el token: sin el no se dice nada mas');
    for (const mala of ['', null, 'Bogota', 'UTC-5', 'GMT+5', 'EST', '-05', 'America/Nada', 'America/Bogota5', 'America/Bogota-5', "America/Bogota'; --", ' America/Bogota', 'A/' + 'b'.repeat(80)]) assert.deepEqual(await errWi(leeWi(tokWa, mala)), E400, String(mala).slice(0, 20));
    assert.deepEqual(await errWi(anonWi.rpc('resumen_widget', { p_token: tokWa })), E400);
    for (const buena of ['UTC', 'GMT', 'America/Port-au-Prince', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5', 'Asia/Kolkata']) assert.equal((await leeWi(tokWa, buena)).data.zona, buena);
    // El token del widget no sirve para nada de lo que hace un Sniper.
    for (const [fn, args] of [['estado_sniper', { p_token: tokWa }], ['registrar_eventos_sniper', { token_sniper: tokWa, eventos: [] }],
      ['auditar_inventario', { token_sniper: tokWa, keko: 'K-Sniper', hotel: 'es', inventario: [] }], ['auditar_mercadillo', { token_sniper: tokWa, keko: 'K-Sniper', hotel: 'es', leida_en: AHORA_WI, ofertas: [] }]]) {
      assert.equal((await errWi(anonWi.rpc(fn, args)))[0], 'PT401', fn);
    }
    assert.deepEqual((await sqlWi("select p.proname as f from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname not like '\\_local%' and has_function_privilege('anon', p.oid, 'execute') order by 1")).map((x) => x.f),
      ['auditar_inventario', 'auditar_mercadillo', 'estado_sniper', 'registrar_eventos_sniper', 'resumen_widget'], 'lo unico que puede llamar la clave publica');
    // Desde la app (con sesion): crear, ver sin la huella, revocar y borrar SOLO los suyos.
    assert.deepEqual((await wi.from('tokens_widget').select('id, nombre, prefijo, creado_en, ultimo_uso, revocado').order('id')).data.map((t) => t.nombre), ['iPhone']);
    assert.equal((await wi.from('tokens_widget').select('hash')).error.code, '42501', 'la huella no se vuelve a leer');
    const propioWi = await wi.from('tokens_widget').insert({ nombre: 'iPad', hash: 'h-ipad', prefijo: 'hbw_ipad' }).select('id, nombre').single();
    assert.equal(propioWi.data.nombre, 'iPad');
    assert.equal((await wi.from('tokens_widget').insert({ nombre: 'x', hash: 'h-x', prefijo: 'x', propietario: uidWb }).select('id')).error.code, '42501', 'ni a nombre de otro');
    await wi.from('tokens_widget').update({ revocado: true }).eq('nombre', 'De B').select('id');
    assert.equal((await leeWi(tokWb)).error, null, 'el de otro usuario no se puede revocar');
    await wi.from('tokens_widget').update({ revocado: true }).eq('nombre', 'iPhone').select('id');
    assert.deepEqual(await errWi(leeWi(tokWa)), E401, 'revocado, deja de leer al instante');
    await wi.from('tokens_widget').delete().eq('id', propioWi.data.id).select('id');
    assert.equal((await sqlWi('select count(*)::int as n from public.tokens_widget'))[0].n, 2);
    assert.equal((await anonWi.from('tokens_widget').select('id')).error.code, '42501', 'la clave publica no ve la tabla');

    // Los archivos del SQL Editor para crear y revocar el token mientras no este en Ajustes.
    const sqlCrear = fs.readFileSync(path.join(__dirname, 'widget', '1-crear-token.sql'), 'utf8');
    const sqlRevocar = fs.readFileSync(path.join(__dirname, 'widget', '2-revocar-tokens.sql'), 'utf8');
    const nWi = async () => (await sqlWi('select count(*)::int as n from public.tokens_widget'))[0].n;
    assert.match((await sqlWi(sqlCrear))[0].token, /^NO SE CREO: hay 2 usuarios/, 'con dos usuarios pide el correo');
    assert.equal(await nWi(), 2);
    const conCorreo = sqlCrear.replace("select ''::text ", "select ' WA@prueba.local'::text ");
    const creados = [(await sqlWi(conCorreo))[0].token, (await sqlWi(conCorreo))[0].token];
    assert.ok(creados.every((t) => /^hbw_[0-9a-f]{64}$/.test(t)) && creados[0] !== creados[1]);
    assert.equal((await leeWi(creados[0])).data.capital.total, vivoWi.data.capital.total, 'el token creado lee lo de ese usuario');
    assert.equal((await sqlWi('select count(*)::int as n from public.tokens_widget t where t::text like $1', ['%' + creados[0].slice(12) + '%']))[0].n, 0, 'el token no queda guardado');
    assert.equal((await sqlWi(sqlRevocar)).length, 3);
    for (const t of [...creados, tokWb]) assert.deepEqual(await errWi(leeWi(t)), E401);
    assert.equal((await anonWi.rpc('estado_sniper', { p_token: tkSn })).error, null, 'los de los Snipers siguen vivos');
    ok('widget: el token solo lee y solo lo de su dueño; no escribe mas que su ultimo uso; invalido, revocado o de un Sniper, 401; zona que no existe o que Postgres leeria al reves («UTC-5»), 400; no sirve para nada de un Sniper; los archivos para crearlo y revocarlo');

    // Sin la migracion 26 (una base con la 25): la app sigue igual y solo la ofrece.
    const w25 = await crearClienteLocal({ omitir: ['20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await w25.crearUsuario('w25@prueba.local', 'clave-w25');
    assert.ok(['42883', 'PGRST202'].includes((await w25.rpc('resumen_widget', { p_token: 'x', p_zona: 'UTC' })).error.code), 'sin la 26: 404 en Supabase');
    const est25 = await crearServicioInstalacion().comprobar(w25.comoAnon());
    // La 26 es opcional (decision del dueño): sin ella no falta nada, asi que no hay aviso ambar.
    assert.deepEqual([est25.instaladas, est25.total, est25.completa, est25.siguiente], [MIGRACIONES.length, MIGRACIONES.length, true, null], 'sin la 26 la app esta completa');
    assert.ok(!est25.migraciones.some((m) => /widget/.test(m.archivo + m.titulo)), 'ni la nombra');
    const sondasWi = async (base) => Promise.all(OPCIONALES.map(async (o) => !['42883', 'PGRST202'].includes((await o.sonda(base.comoAnon())).error.code)));
    assert.deepEqual([await sondasWi(w25), await sondasWi(wi)], [[false, false], [true, true]], 'sus sondas, por si algun dia hacen falta');
    const mig27 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261023000000_periodos_widget.sql'), 'utf8');
    await assert.rejects(w25.pg.exec(mig27), /Falta ejecutar antes 20261022000000_resumen_widget\.sql/, 'la 27, sin la 26, no entra');
    await wi.cerrar();
    // La tarjeta de Ajustes: sin la 26 solo pide instalarla; despues funciona, y cada usuario ve lo suyo.
    const uid25b = await w25.crearUsuario('w25b@prueba.local', 'clave-w25b');
    await w25.auth.signInWithPassword({ email: 'w25@prueba.local', password: 'clave-w25' });
    const conex25 = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: w25 });
    await conex25.iniciar();
    const neg25 = crearServicioNegocio({ conexion: conex25, furnidata: { estado: () => ({ disponible: false }), porSpriteId: () => null } });
    assert.deepEqual(await neg25.listarTokensWidget(), { disponible: false, periodos: false, tokens: [] });
    for (const f of [() => neg25.crearTokenWidget('iPhone'), () => neg25.revocarTokenWidget(1), () => neg25.borrarTokenWidget(1)]) await assert.rejects(f(), (e) => e.code === 428 && /20261022000000_resumen_widget/.test(e.message));
    await w25.pg.exec('alter default privileges in schema public grant all on tables to anon, authenticated; '
      + 'alter default privileges in schema public grant execute on functions to anon, authenticated;');
    const mig26 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261022000000_resumen_widget.sql'), 'utf8');
    await w25.pg.exec(mig26);
    await w25.pg.query("insert into public.tokens_widget (propietario, nombre, hash, prefijo) values ($1, 'De otro', 'h-otro', 'hbw_otro')", [uid25b]);
    const deApp = await neg25.crearTokenWidget('iPhone');
    assert.deepEqual([(await neg25.listarTokensWidget()).disponible, (await neg25.listarTokensWidget()).periodos], [true, false], 'con la 26 sola, la tarjeta sabe que falta la 27');
    assert.deepEqual((await neg25.listarTokensWidget()).tokens.map((t) => t.nombre), ['iPhone'], 'cada usuario, los suyos');
    const idOtro = (await w25.pg.query("select id from public.tokens_widget where nombre = 'De otro'")).rows[0].id;
    for (const f of [neg25.borrarTokenWidget, neg25.revocarTokenWidget]) await assert.rejects(f(idOtro), (e) => e.code === 404);
    assert.deepEqual(await neg25.revocarTokenWidget(deApp.id), { revocado: true });
    assert.deepEqual((await neg25.listarTokensWidget()).tokens, []);
    await w25.pg.query('delete from auth.users where id = $1', [uid25b]);
    assert.equal((await w25.pg.query('select count(*)::int as n from public.tokens_widget')).rows[0].n, 0, 'borrar el usuario borra sus tokens');
    const tokUno = (await w25.pg.query(sqlCrear)).rows[0].token;
    assert.match(tokUno, /^hbw_/, 'con un solo usuario no hay que escribir nada');
    await w25.pg.exec(mig26);
    assert.equal((await w25.comoAnon().rpc('resumen_widget', { p_token: tokUno, p_zona: 'America/Bogota' })).data.v, 1, 'correrla otra vez conserva los tokens');
    // Con la 26 y sin la 27 el widget lee igual, sin los datos nuevos; la 27 los agrega y entra dos veces.
    const leeUno = async () => (await w25.comoAnon().rpc('resumen_widget', { p_token: tokUno, p_zona: 'America/Bogota' })).data;
    assert.deepEqual([await sondasWi(w25), 'todo' in (await leeUno()).realizado, 'historia' in (await leeUno())], [[true, false], false, false]);
    for (let i = 0; i < 2; i++) await w25.pg.exec(mig27);
    assert.deepEqual([await sondasWi(w25), (await leeUno()).historia, (await leeUno()).realizado.todo.ventas, (await leeUno()).v], [[true, true], [], 0, 1]);
    assert.equal((await neg25.listarTokensWidget()).periodos, true, 'y que ya no falta');
    assert.deepEqual((await w25.pg.query("select r.rolname || ' ' || f.proname as permiso from pg_proc f cross join (values ('anon'), ('authenticated')) r(rolname) "
      + "where f.proname in ('resumen_widget', '_resumen_widget', '_token_widget_valido', '_zona_horaria_valida', '_cifra_widget', '_hora_widget', '_variacion_widget', '_dias_por_tramo_widget') and has_function_privilege(r.rolname, f.oid, 'execute') order by 1")).rows.map((x) => x.permiso),
    ['anon resumen_widget', 'authenticated resumen_widget'], 'las internas, cerradas para todos');
    assert.deepEqual((await w25.pg.query("select r.rolname || ' ' || p.priv as permiso from (values ('anon'), ('authenticated')) r(rolname) cross join (values ('select'), ('insert'), ('update'), ('delete'), ('truncate')) p(priv) "
      + "where has_table_privilege(r.rolname, 'public.tokens_widget', p.priv) order by 1")).rows.map((x) => x.permiso), ['authenticated delete'], 'lo demas, solo por columnas');
    assert.equal((await crearServicioInstalacion().comprobar(w25.comoAnon())).completa, true);
    await w25.cerrar();
    const w24 = await crearClienteLocal({ omitir: ['20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    // Lo que copia el asistente a quien no tiene ninguna: las dos en un solo texto y en una transaccion, como el SQL Editor.
    const w25j = await crearClienteLocal({ omitir: OPCIONALES.map((o) => o.archivo) });
    for (let i = 0; i < 2; i++) await w25j.pg.exec('begin;\n' + [mig26, mig27].join('\n\n') + '\ncommit;');
    assert.deepEqual(await sondasWi(w25j), [true, true]); await w25j.cerrar();
    await assert.rejects(w24.pg.exec(mig26), /Falta ejecutar antes 20261021000000_auditoria_con_mercadillo\.sql/, 'sin la 25 no entra');
    await w24.cerrar();
    ok('widget sin las migraciones 26 y 27 (base con la 25): son opcionales, la app esta completa y no las pide; con la 26 sola el widget lee igual; entran dos veces y conservan los tokens; con los permisos por defecto de Supabase solo queda abierta la funcion del widget; sin la anterior no entran');

    // ── App actualizada sobre una base que aun no tiene la migracion 20261007000000 ──
    const sinAuditoria = await crearClienteLocal({ omitir: ['20261007000000_auditoria_inventario.sql', '20261008000000_kekos_manuales.sql', '20261009000000_costos_auditoria.sql', '20261010000000_costos_por_tramo.sql', '20261011000000_inventario_en_vivo.sql', '20261012000000_limpieza_tokens.sql', '20261013000000_origen_con_evidencia.sql', '20261014000000_inventario_por_keko.sql', '20261015000000_ventas_sniper.sql', '20261016000000_hora_ventas_manuales.sql', '20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await sinAuditoria.crearUsuario('dani@prueba.local', 'clave-dani');
    await sinAuditoria.auth.signInWithPassword({ email: 'dani@prueba.local', password: 'clave-dani' });
    const conexD = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: sinAuditoria });
    await conexD.iniciar();
    const negD = crearServicioNegocio({ conexion: conexD, furnidata });
    const compraD = await negD.crearCompra({ nombre: 'Cara con Cicatrices', cantidad: 2, precio_compra: 30 });
    await negD.crearCompra({ furni_id: compraD.furni_id, cantidad: 1, precio_compra: 31 });
    const ventaD = await negD.venderEnMano(compraD.furni_id, { cantidad: 1, precio: 50 });
    assert.equal(ventaD.cantidad, 1);
    assert.deepEqual(await negD.resumenAuditoria(), { pendientes: 0, kekos: [], sin_migracion: true });
    await negD.crearToken('VPS de dani');
    assert.deepEqual((await negD.listarTokens()).map((t) => [t.nombre, t.keko]), [['VPS de dani', undefined]], 'sin la migracion, los tokens se listan sin keko');
    assert.deepEqual(await negD.listarKekos(), { disponible: false, kekos: [] });
    await rechaza(negD.auditoria(), /Falta instalar la migracion 20261007000000/);
    await sinAuditoria.cerrar();
    ok('app 1.1 sobre una base sin la migracion de auditoria: + Compra, la venta manual y los tokens siguen funcionando; la auditoria pide instalarla');

    // ── App 1.2 sobre una base con la migracion 11 pero sin la 12 ──
    const sinKekos = await crearClienteLocal({ omitir: ['20261008000000_kekos_manuales.sql', '20261009000000_costos_auditoria.sql', '20261010000000_costos_por_tramo.sql', '20261011000000_inventario_en_vivo.sql', '20261012000000_limpieza_tokens.sql', '20261013000000_origen_con_evidencia.sql', '20261014000000_inventario_por_keko.sql', '20261015000000_ventas_sniper.sql', '20261016000000_hora_ventas_manuales.sql', '20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await sinKekos.crearUsuario('eva@prueba.local', 'clave-eva');
    await sinKekos.auth.signInWithPassword({ email: 'eva@prueba.local', password: 'clave-eva' });
    const conexE = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: sinKekos });
    await conexE.iniciar();
    const negE = crearServicioNegocio({ conexion: conexE, furnidata });
    assert.deepEqual(await negE.listarKekos(), { disponible: false, kekos: [] });
    assert.equal((await negE.crearCompra({ nombre: 'Cara con Cicatrices', cantidad: 1, precio_compra: 30, keko: 'Bodega' })).keko, 'Bodega');
    await rechaza(negE.crearKeko('Bodega'), /Falta instalar el esquema/);
    await sinKekos.cerrar();
    ok('app 1.2 sobre una base sin la migracion de kekos: no hay lista (el formulario no pide keko) y la compra con keko sigue funcionando');

    // ── Base con la 12 pero sin la 13: el Sniper ya manda costos y la base los ignora ──
    const sinCostos = await crearClienteLocal({ omitir: ['20261009000000_costos_auditoria.sql', '20261010000000_costos_por_tramo.sql', '20261011000000_inventario_en_vivo.sql', '20261012000000_limpieza_tokens.sql', '20261013000000_origen_con_evidencia.sql', '20261014000000_inventario_por_keko.sql', '20261015000000_ventas_sniper.sql', '20261016000000_hora_ventas_manuales.sql', '20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await sinCostos.crearUsuario('fede@prueba.local', 'clave-fede');
    await sinCostos.auth.signInWithPassword({ email: 'fede@prueba.local', password: 'clave-fede' });
    const conexF = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: sinCostos });
    await conexF.iniciar();
    const negF = crearServicioNegocio({ conexion: conexF, furnidata });
    const tkF = await negF.crearToken('VPS de fede');
    r = await sinCostos.comoAnon().rpc('auditar_inventario', { token_sniper: tkF.token, keko: 'KekoF', hotel: 'es',
      inventario: [{ sprite_id: deco.sprite_id, tipo: deco.tipo, cantidad: 3, costo_unidad: 25, unidades_con_costo: 2, costo_medio: true }] });
    assert.equal(r.error, null);
    const filaF = (await negF.auditoria('KekoF')).filas[0];
    assert.deepEqual([filaF.categoria, filaF.costo_unidad], ['no_registrado', undefined]);
    assert.deepEqual((await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'costos.js')).href)).tramosDelSniper(filaF), []);
    await sinCostos.cerrar();
    ok('base sin la migracion de costos: el inventario del Sniper con costos entra igual (los ignora) y la bandeja no propone costo');

    // ── Base con la 13 pero sin la 14: el Sniper ya manda un elemento por costo ──
    const sinTramos = await crearClienteLocal({ omitir: ['20261010000000_costos_por_tramo.sql', '20261011000000_inventario_en_vivo.sql', '20261012000000_limpieza_tokens.sql', '20261013000000_origen_con_evidencia.sql', '20261014000000_inventario_por_keko.sql', '20261015000000_ventas_sniper.sql', '20261016000000_hora_ventas_manuales.sql', '20261017000000_regreso_mercadillo.sql', '20261018000000_precio_kekos_manuales.sql', '20261019000000_publicar_lo_caducado.sql', '20261020000000_foto_mercadillo.sql', '20261021000000_auditoria_con_mercadillo.sql', '20261022000000_resumen_widget.sql', '20261023000000_periodos_widget.sql'] });
    await sinTramos.crearUsuario('gabi@prueba.local', 'clave-gabi');
    await sinTramos.auth.signInWithPassword({ email: 'gabi@prueba.local', password: 'clave-gabi' });
    const conexG = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: sinTramos });
    await conexG.iniciar();
    const negG = crearServicioNegocio({ conexion: conexG, furnidata });
    const tkG = await negG.crearToken('VPS de gabi');
    r = await sinTramos.comoAnon().rpc('auditar_inventario', { token_sniper: tkG.token, keko: 'KekoG', hotel: 'es',
      inventario: [{ sprite_id: deco.sprite_id, tipo: deco.tipo, cantidad: 1, costo_unidad: 10 }, { sprite_id: deco.sprite_id, tipo: deco.tipo, cantidad: 1, costo_unidad: 20 }] });
    assert.equal(r.error, null);
    const filaG = (await negG.auditoria('KekoG')).filas[0];
    assert.equal(filaG.costos, undefined);
    await new Promise((listo) => setTimeout(listo, 50));
    assert.equal(conexG.auditoriaEnVivo(), false, 'sin la migracion 20261011000000 la app no escucha la foto en vivo (y no se suscribe)');
    await negG.revocarToken(tkG.id);
    assert.deepEqual(await negG.vistaLimpieza([tkG.id]), { disponible: false }, 'sin la migracion 20261012000000 no hay vista previa de la limpieza');
    await rechaza(negG.borrarToken(tkG.id, { limpieza: true }), /20261012000000_limpieza_tokens/);
    assert.deepEqual(await negG.borrarToken(tkG.id), { borrados: 1 }, 'el borrado simple sigue funcionando sin la migracion');
    assert.deepEqual((await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'core', 'costos.js')).href)).tramosDelSniper(filaG),
      [{ costo: 15, unidades: 2, medio: true }], 'sin la migracion, un solo tramo: el promedio, marcado como tal');
    await sinTramos.cerrar();
    ok('base sin la migracion de tramos: los elementos por costo entran y la bandeja propone su promedio como en la 1.3.0');

    // ── Auditoria en vivo (migracion 20261011000000): la foto del Sniper llega por Realtime ──
    const vivo = await crearClienteLocal();
    await vivo.crearUsuario('vivi@prueba.local', 'clave-vivi');
    await vivo.auth.signInWithPassword({ email: 'vivi@prueba.local', password: 'clave-vivi' });
    const appVivo = await crearApp({ dirDatos: dir, clienteFijo: vivo, iniciarCatalogo: false, log: () => {}, esperaInventarioMs: 20 });
    const finVivo = Date.now() + 3000;
    while (!appVivo.conexion.auditoriaEnVivo()) {
      assert.ok(Date.now() < finVivo, 'con la migracion 20261011000000 la app escucha la foto en vivo');
      await new Promise((listo) => setTimeout(listo, 20));
    }
    const caraV = await appVivo.negocio.crearCompra({ nombre: 'Cara con Cicatrices', cantidad: 2, precio_compra: 30, keko: 'KekoV' });
    const furniV = await appVivo.negocio.furniPorId(caraV.furni_id);
    const tkV = await appVivo.negocio.crearToken('VPS en vivo');
    const siguienteAuditoria = () => new Promise((resolve, reject) => {
      const espera = setTimeout(() => { appVivo.eventos.off('evento', alLlegar); reject(new Error('no llego la auditoria en vivo')); }, 3000);
      function alLlegar(e) {
        if (e.tipo !== 'auditoria') return;
        clearTimeout(espera);
        appVivo.eventos.off('evento', alLlegar);
        resolve(e);
      }
      appVivo.eventos.on('evento', alLlegar);
    });
    const fotoV = async (cantidad) => {
      const llega = siguienteAuditoria();
      const rr = await vivo.comoAnon().rpc('auditar_inventario', { token_sniper: tkV.token, keko: 'KekoV', hotel: 'es',
        inventario: [{ sprite_id: furniV.sprite_id, tipo: furniV.tipo, cantidad }] });
      assert.equal(rr.error, null);
      return llega;
    };
    let evV = await fotoV(2);
    assert.deepEqual([evV.avisos, evV.resumen.pendientes], [[], 0], 'la primera foto cuadra: sin aviso');
    evV = await fotoV(3);
    assert.deepEqual([evV.resumen.pendientes, evV.avisos.length, evV.avisos[0].keko, evV.avisos[0].silencioso], [1, 1, 'KekoV', false], 'una unidad de mas: aviso');
    assert.equal(evV.avisos[0].breve, 'Auditoría de KekoV: 1 furni con una diferencia nueva');
    evV = await fotoV(3);
    assert.deepEqual(evV.avisos, [], 'la misma foto otra vez (el Sniper la reenvia tras cada tanda): sin aviso');
    evV = await fotoV(2);
    assert.deepEqual([evV.avisos, evV.resumen.pendientes], [[], 0], 'resuelto: sin aviso y el numero del menu vuelve a 0');
    // La foto del Mercadillo llega por el mismo canal (migracion 20261021000000). Una oferta que la app no
    // tiene, recien vista y con el inventario de antes, se aclara: ni cuenta ni avisa. Al cumplirse los
    // 10 minutos la app vuelve a mirar sola, sin otra foto, y entonces si.
    const llegaMk = siguienteAuditoria();
    const fotoMkV = await vivo.comoAnon().rpc('auditar_mercadillo', { token_sniper: tkV.token, keko: 'KekoV', hotel: 'es', leida_en: Date.now(),
      ofertas: [{ offer_id: 77, sprite_id: 990077, tipo: 'suelo', precio_lista: 40, caduca_en: Date.now() + 100 * 3600000, numero_ltd: null }] });
    assert.deepEqual([fotoMkV.error, fotoMkV.data.guardada], [null, true]);
    evV = await llegaMk;
    assert.deepEqual([evV.avisos, evV.resumen.pendientes, evV.resumen.kekos[0].leida_en !== null, evV.resumen.hasta > Date.now()], [[], 0, true, true]);
    await vivo.pg.query("update public.mercadillo_diferencias set primera_vez = now() - interval '9 minutes 59.5 seconds'");
    const alCumplirse = siguienteAuditoria();
    assert.equal((await appVivo.negocio.resumenAuditoria()).pendientes, 0, 'abrir la app programa la revision');
    evV = await alCumplirse;
    assert.deepEqual([evV.resumen.pendientes, evV.resumen.hasta, evV.avisos.map((x) => x.breve)], [1, null, ['Auditoría de KekoV: 1 furni con una diferencia nueva']]);
    await appVivo.cerrar();
    ok('auditoria en vivo: la foto del Sniper llega al instante, el numero del menu se pone al dia y solo se avisa de diferencias nuevas');

    const est = await anon.rpc('estado_sniper', { p_token: tk.token });
    assert.equal(est.data.ok, true);
    assert.equal(est.data.pendientes, 0);
    await negocio.revocarToken(tk.id);
    r = await sniper([compraVelo('cmp_9', 1, 1)]);
    assert.equal(r.error.code, 'PT401');
    ok('estado_sniper responde; un token revocado deja de funcionar al instante');

    const eventosDe = async () => (await clienteA.pg.query('select count(*)::int as n from public.eventos_sniper where token_id is null or token_id = $1', [tk.id])).rows[0].n;
    const eventosAntes = await eventosDe();
    assert.ok(eventosAntes > 0);
    const tkActivo = await negocio.crearToken('VPS activo');
    await rechaza(negocio.borrarToken(tkActivo.id), /revócalo primero/);
    assert.deepEqual(await negocio.borrarToken(tk.id), { borrados: 1 });
    assert.ok(!(await negocio.listarTokens()).some((t) => t.id === tk.id), 'el token eliminado ya no esta en la tabla');
    assert.equal(await eventosDe(), eventosAntes, 'los eventos que envio ese sniper se conservan (sin token)');
    await rechaza(negocio.borrarToken(tk.id), /no existe/);
    const tkViejo = await negocio.crearToken('VPS viejo');
    await negocio.revocarToken(tkViejo.id);
    await negocio.revocarToken(tkActivo.id);
    assert.deepEqual(await negocio.borrarTokensRevocados(), { borrados: 2 });
    assert.ok((await negocio.listarTokens()).every((t) => !t.revocado), 'solo quedan los activos');
    ok('tokens: uno revocado se elimina de la base (uno activo no), tambien todos los revocados a la vez, y lo que envio ese sniper se conserva');

    // ── Limpieza profunda (migracion 20261012000000): el token Y los datos de su keko ──
    const kL = 'KekoLimpio';
    const tkL1 = await negocio.crearToken('VPS limpieza 1');
    const tkL2 = await negocio.crearToken('VPS limpieza 2');
    const fotoL = (token, keko, cantidad) => anon.rpc('auditar_inventario', { token_sniper: token, keko, hotel: 'es', inventario: [{ sprite_id: velo.sprite_id, tipo: velo.tipo, cantidad }] });
    assert.equal((await fotoL(tkL1.token, kL, 4)).error, null);
    assert.equal((await sniper([compraVelo('limp_1', 3, 40)], tkL1.token)).error, null);
    const veloIdL = (await negocio.listarFurnis()).find((f) => f.sprite_id === velo.sprite_id && f.tipo === velo.tipo).id;
    const ventaL = await negocio.crearCompra({ furni_id: veloIdL, cantidad: 1, precio_compra: 50, keko: 'kekolimpio' });
    await negocio.venderEnMano(veloIdL, { cantidad: 1, precio: 80, keko: 'kekolimpio', lote_id: ventaL.id });
    await negocio.excluirDeAuditoria({ keko: kL, sprite_id: velo.sprite_id, tipo: velo.tipo, unidades: 1, habbo: 4, app: 3 });
    const otroL = await negocio.crearCompra({ furni_id: veloIdL, cantidad: 2, precio_compra: 45, keko: 'OtroKeko' });
    assert.equal((await fotoL(tkL2.token, 'kekolimpio', 4)).error, null);
    await negocio.revocarToken(tkL1.id);
    let vistaL = await negocio.vistaLimpieza([tkL1.id]);
    assert.deepEqual([vistaL.disponible, vistaL.bloqueada, vistaL.kekos.map((k) => [k.keko, k.activos])], [true, true, [[kL, ['VPS limpieza 2']]]],
      'el keko tiene un token activo (el mismo keko de Habbo, sin distinguir mayusculas): la limpieza esta bloqueada');
    await rechaza(negocio.borrarToken(tkL1.id, { limpieza: true }), /token activo «VPS limpieza 2»/);
    assert.ok((await negocio.listarTokens()).some((t) => t.id === tkL1.id), 'bloqueada, no se borra nada: ni siquiera el token');
    await negocio.revocarToken(tkL2.id);
    vistaL = await negocio.vistaLimpieza([tkL1.id]);
    const kVista = vistaL.kekos[0];
    assert.deepEqual([vistaL.bloqueada, kVista.lotes_en_mano, kVista.en_mano, kVista.ventas, kVista.vendidas, !!kVista.foto, kVista.exclusiones, vistaL.eventos],
      [false, 1, 3, 1, 1, true, 1, 1], 'sin tokens activos, la vista previa dice exactamente lo que se borra');
    const limpio = await negocio.borrarToken(tkL1.id, { limpieza: true });
    assert.deepEqual([limpio.borrados, limpio.kekos, limpio.lotes, limpio.eventos], [1, [kL], 2, 1]);
    const quedaL = async (sql) => (await clienteA.pg.query(sql)).rows[0].n;
    assert.equal(await quedaL("select count(*)::int as n from public.compras where lower(keko) = 'kekolimpio'"), 0, 'se borran sus lotes en mano, publicados y vendidos');
    assert.equal(await quedaL("select count(*)::int as n from public.inventario_habbo where lower(keko) = 'kekolimpio'"), 0, 'y la foto de su inventario');
    assert.equal(await quedaL("select count(*)::int as n from public.exclusiones_auditoria where lower(keko) = 'kekolimpio'"), 0, 'y sus exclusiones');
    assert.equal((await negocio.compraPorId(otroL.id)).cantidad, 2, 'lo de otros kekos no se toca');
    assert.equal((await negocio.listarTokens()).find((t) => t.id === tkL2.id).keko, null, 'el otro token revocado olvida ese keko');
    assert.ok(!(await negocio.listarKekos()).kekos.some((k) => k.nombre.toLowerCase() === 'kekolimpio'), 'el keko desaparece de la app');
    await negocio.borrarTokensRevocados({ limpieza: true });
    assert.ok((await negocio.listarTokens()).every((t) => !t.revocado), 'tambien todos los revocados a la vez (sin keko no hay datos que borrar)');
    const tkVivo = await negocio.crearToken('VPS vivo');
    await rechaza(negocio.vistaLimpieza([tkVivo.id]), /revócalo primero/);
    ok('limpieza profunda: borra el token y todos los datos de su keko (lotes, ventas, foto, exclusiones, historial) salvo que el keko tenga un token activo; se ve antes lo que se borra');

    // ── Aislamiento entre usuarios + importacion de Excel ──
    const clienteB = clienteA.comoAnon();
    await clienteB.auth.signInWithPassword({ email: 'beto@prueba.local', password: 'clave-beto' });
    const conexB = crearServicioConexion({ eventos: new EventEmitter(), clienteFijo: clienteB });
    await conexB.iniciar();
    const negB = crearServicioNegocio({ conexion: conexB, furnidata });
    assert.equal((await negB.listarFurnis()).length, 0);
    assert.deepEqual((await negB.listarKekos()).kekos, [], 'los kekos tambien son de cada usuario');
    ok('RLS: el segundo usuario no ve nada del primero');
    // Planilla de prueba con la misma estructura que la plantilla del usuario (hojas
    // Inventario, Mercadillo y Resumen), generada aqui: el repositorio no guarda Excels.
    const rutaExcel = path.join(dir, 'planilla-de-prueba.xlsx');
    const libro = new ExcelJS.Workbook();
    const hInv = libro.addWorksheet('Inventario');
    hInv.addRow(['Furni', 'Moneda de venta', 'Precio venta x und']);
    hInv.addRow(['Dragón Velo de Arena', 'Créditos', 900]);
    hInv.addRow(['cara con cicatrices', 'Créditos', 40]);
    hInv.addRow(['Furni Inventado XYZ', 'Créditos', 10]);
    const hMer = libro.addWorksheet('Mercadillo');
    hMer.addRow(['Estado', 'Furni', 'Cantidad', 'Moneda de compra', 'Precio compra x und']);
    hMer.addRow(['En venta', 'Dragón Velo de Arena', 2, 'Créditos', 700]);
    hMer.addRow(['Vendido', 'Dragón Velo de Arena', 1, 'Créditos', 650]);
    hMer.addRow(['En venta', 'cara con cicatrices', 3, 'Lingos', 1]);
    hMer.addRow(['Vendido', 'Furni Inventado XYZ', 1, 'Créditos', 6]);
    hMer.addRow(['En venta', 'Furni Inventado XYZ', 0, 'Créditos', 5]);
    const hRes = libro.addWorksheet('Resumen');
    hRes.addRow(['Creditos por 1 Lingo:', 50]);
    hRes.addRow(['Unidades en venta', 5]);
    hRes.addRow(['Invertido', 2 * 700 + 3 * 50]);
    hRes.addRow(['Ganancia realizada', (900 - 650) + (10 - 6)]);
    await libro.xlsx.writeFile(rutaExcel);

    const datosExcel = await leerExcel(rutaExcel);
    const inf = await importarDatos(negB, furnidata, datosExcel, {});
    const e = (k) => datosExcel.resumenExcel[normalizar(k)];
    assert.deepEqual([inf.furnis, inf.compras, inf.tasa], [3, 4, 50]);
    assert.deepEqual(inf.correcciones.map((c) => [c.excel, c.oficial]), [['cara con cicatrices', 'Cara con Cicatrices']]);
    assert.deepEqual(inf.sinVincular.map((x) => x.nombre), ['Furni Inventado XYZ']);
    assert.ok(inf.avisos.some((a) => /cantidad invalida/.test(a)), 'la fila con cantidad 0 se omite con aviso');
    // Lo importado queda en mano: sin precio ni ganancia esperada (el precio de la hoja
    // Inventario solo congela las ventas que el Excel ya tenia). 3 lingos a 50 = 150 cr.
    assert.equal(inf.resumen.stock.unidades, e('Unidades en venta'));
    assert.equal(inf.resumen.stock.costo_cr, e('Invertido'));
    assert.equal(inf.resumen.vendido.ganancia_cr, e('Ganancia realizada'));
    assert.equal(inf.resumen.publicado.unidades, 0);
    assert.equal(inf.resumen.publicado.ganancia_cr, 0);
    assert.equal(inf.resumen.datos.perdidas.length, 0);
    const furnisB = await negB.listarFurnis();
    assert.ok(furnisB.every((fb) => fb.ganancia_esperada_cr === null), 'nada importado tiene ganancia esperada');
    const precioGuardado = (await clienteA.pg.query('select count(*)::int as n from public.furnis f join auth.users u on u.id = f.propietario where u.email = $1 and f.precio_venta is not null', ['beto@prueba.local'])).rows[0].n;
    assert.equal(precioGuardado, 0, 'el importador ya no guarda un precio en el furni');
    await rechaza(importarDatos(negB, furnidata, datosExcel, {}), /ya tiene furnis/);
    assert.equal((await negocio.listarFurnis()).some((x) => x.nombre === 'Furni Inventado XYZ'), false, 'lo importado por otro usuario no se ve');
    ok('Excel importado en UNA transaccion (planilla de prueba): 3 furnis y 4 lotes; nombre corregido al oficial, uno sin vincular, fila invalida avisada, lingos a 50; stock, inversion y ganancia realizada iguales a la hoja Resumen; queda en mano');

    // ── Base de produccion a la que le falta 20260930000000 (caso real): la migracion
    //    20261001000000 se aplica sola, completa lo que faltaba y pasa a neto la venta vieja ──
    const posteriores = fs.readdirSync(path.join(__dirname, '..', 'supabase', 'migrations')).filter((x) => x >= '20260930000000');
    const sinVentaNeta = await crearClienteLocal({ omitir: posteriores });
    const pgS = sinVentaNeta.pg;
    const uidS = await sinVentaNeta.crearUsuario('sin-venta-neta@prueba.local', 'clave');
    const furniS = (await pgS.query("insert into public.furnis (propietario, nombre, precio_venta) values ($1, 'Furni de prueba', 400) returning id", [uidS])).rows[0].id;
    const loteS = (await pgS.query(
      "insert into public.compras (propietario, furni_id, cantidad, precio_compra, estado, precio_lista, moneda_lista, publicado_en) values ($1, $2, 2, 300, 'publicado', 350, 'creditos', now()) returning id",
      [uidS, furniS])).rows[0].id;
    const ventaS = (await pgS.query('select public.vender_lote($1, 1) as r', [loteS])).rows[0].r;
    assert.equal((await pgS.query('select precio_venta from public.compras where id = $1', [ventaS.venta_id])).rows[0].precio_venta, 350, 'antes: se guardaba el bruto');
    const sqlPublicacion = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261001000000_publicacion_manual.sql'), 'utf8');
    await pgS.exec(sqlPublicacion);
    await pgS.exec(sqlPublicacion);
    const filaS = (await pgS.query('select precio_venta_real, comision_venta, comision_pagada_cr, publicado_por, ganancia_cr from public.v_compras where id = $1', [ventaS.venta_id])).rows[0];
    assert.deepEqual(filaS, { precio_venta_real: 342, comision_venta: 8, comision_pagada_cr: 8, publicado_por: 'sniper', ganancia_cr: 42 });
    assert.equal((await pgS.query('select publicado_por from public.compras where id = $1', [loteS])).rows[0].publicado_por, 'sniper');
    const revS = (await pgS.query('select public.revertir_venta($1) as r', [ventaS.venta_id])).rows[0].r;
    assert.equal(revS.fusionada, true);
    const nuevaS = (await pgS.query('select public.vender_lote($1, 1) as r', [loteS])).rows[0].r;
    assert.equal(nuevaS.precio_venta, 342, 'despues: se guarda el neto');
    assert.ok((await pgS.query("select to_regprocedure('public.publicar_lote(bigint, integer, numeric)') as f")).rows[0].f);
    await sinVentaNeta.cerrar();
    ok('migracion 20261001000000 en una base SIN la 20260930000000: se aplica (dos veces), completa comision_venta y pasa a neto la venta vieja (350 -> 342)');

    // ── API local ──
    let h = await pedir(puerto, 'GET', '/api/cuenta');
    assert.equal(h.json.estado, 'lista');
    assert.equal(h.json.version, paquete.version, 'la cuenta dice que version corre (ventana de novedades)');
    h = await pedir(puerto, 'GET', '/api/furnidata/buscar?q=' + encodeURIComponent('dragon velo'));
    assert.equal(h.json[0].nombre, 'Dragón Velo de Arena');
    h = await pedir(puerto, 'POST', '/api/furnis', { cuerpo: { nombre: 'Furni Inventado XYZ' } });
    assert.equal(h.status, 422);
    h = await pedir(puerto, 'GET', '/api/pendientes');
    assert.equal(h.json.length, (await negocio.pendientesPorFurni()).length);
    ok('API local: cuenta, buscador, validacion y pendientes');

    // ── Fase 3 de la 1.6.1: tiempo maximo con Supabase y registro-errores.log ──
    // Una «Supabase» que nunca contesta: error claro (504) en el tiempo maximo, UNA sola
    // peticion (postgrest-js no reintenta lo cancelado).
    let pedidasLento = 0;
    const supaLenta = http.createServer(() => { pedidasLento++; });
    await new Promise((r) => supaLenta.listen(0, '127.0.0.1', r));
    const clienteLento = require('@supabase/supabase-js').createClient('http://127.0.0.1:' + supaLenta.address().port, 'clave-de-prueba',
      { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: fetchConEspera(250) } });
    const t0 = Date.now();
    await assert.rejects(datosSupabase(clienteLento.from('v_compras').select('*')), (e) => {
      assert.deepEqual([e.code, e.codigo], [504, 'SUPABASE_SIN_RESPUESTA']);
      assert.match(e.message, /^Supabase no respondió en .* Revisa tu internet/);
      return true;
    });
    assert.ok(Date.now() - t0 < 5000 && pedidasLento === 1, 'corta en el tiempo maximo y sin reintentos');
    supaLenta.closeAllConnections();
    supaLenta.close();
    // El archivo: una linea al arrancar, los 500 del servidor (con donde) y lo que envia la
    // interfaz; los errores del usuario (4xx) no; tokens tachados.
    const listarOriginal = negocio.listarCompras;
    negocio.listarCompras = () => Promise.resolve().then(() => { const f = undefined; return f.id; });
    h = await pedir(puerto, 'GET', '/api/compras');
    negocio.listarCompras = listarOriginal;
    assert.equal(h.status, 500);
    assert.match(h.json.detalle || '', /^at /, 'el 500 dice donde fallo');
    h = await pedir(puerto, 'POST', '/api/registro-errores', { cuerpo: { errores: [{ origen: 'seccion', ruta: 'Inventario › lote Nº 7',
      mensaje: 'Error al dibujar: dato raro', detalle: 'token hbi_ABCDEFGHIJ123 y hbw_ABCDEFGHIJ456 en la pila' }] } });
    assert.deepEqual([h.status, h.json.anotados], [200, 1]);
    h = await pedir(puerto, 'POST', '/api/furnis', { cuerpo: { nombre: 'Furni Inventado XYZ' } });
    assert.equal(h.status, 422);
    await registroApp.pendiente();
    const textoReg = fs.readFileSync(path.join(dir, 'registro-errores.log'), 'utf8');
    assert.match(textoReg, /=== \d{4}-\d\d-\d\d \d\d:\d\d:\d\d · Habbo Inventario \d+\.\d+\.\d+ · /, 'una linea al arrancar, con la version');
    assert.match(textoReg, /servidor · GET \/api\/compras · 500\n    Cannot read properties of undefined \(reading 'id'\)\n    at /);
    assert.match(textoReg, /interfaz · seccion · Inventario › lote Nº 7\n    Error al dibujar: dato raro\n    token hbi_… y hbw_… en la pila/);
    assert.ok(!/ABCDEFGHIJ123|422/.test(textoReg), 'sin tokens y sin los errores del usuario');
    // Tope: al pasarlo, el archivo pasa a .anterior.log y empieza otro.
    const dirReg = fs.mkdtempSync(path.join(os.tmpdir(), 'hbi-registro-'));
    const regChico = crearRegistroErrores({ dirDatos: dirReg, version: '9.9.9', tope: 60 });
    await regChico.anotar({ mensaje: 'primero con un texto largo para pasar el tope de prueba' });
    await regChico.anotar({ mensaje: 'segundo' });
    assert.deepEqual(fs.readdirSync(dirReg).sort(), ['registro-errores.anterior.log', 'registro-errores.log']);
    assert.match(fs.readFileSync(path.join(dirReg, 'registro-errores.log'), 'utf8'), /segundo/);
    await crearRegistroErrores({ dirDatos: null, version: 'x' }).anotar({ mensaje: 'sin carpeta: no escribe ni falla' });
    fs.rmSync(dirReg, { recursive: true, force: true });
    ok('fase 3: Supabase sin respuesta se corta en el tiempo maximo (504 claro, sin reintentos); registro-errores.log anota el arranque, los 500 con donde y lo de la interfaz, sin tokens ni errores del usuario, con tope');
    h = await pedir(puerto, 'POST', `/api/compras/${lote.id}/revertir`, { crudo: 'x=1', tipo: 'application/x-www-form-urlencoded' });
    assert.equal(h.status, 415);
    h = await pedir(puerto, 'GET', '/api/resumen', { origin: 'https://sitio-malicioso.com' });
    assert.equal(h.status, 403);
    h = await pedir(puerto, 'GET', '/api/resumen', { host: 'atacante.com' });
    assert.equal(h.status, 403);
    h = await pedir(puerto, 'GET', '/api/resumen', { origin: `http://127.0.0.1:${puerto}` });
    assert.equal(h.status, 200);
    // La letra sale del propio servidor: sin internet y con su tipo.
    const letraH = await fetch(`http://127.0.0.1:${puerto}/fuentes/InterVariable.woff2`);
    assert.deepEqual([letraH.status, letraH.headers.get('content-type'), (await letraH.arrayBuffer()).byteLength], [200, 'font/woff2', 352240], 'la letra de la app');
    ok('API local blindada: formularios 415, otro sitio 403, DNS rebinding 403; la app entra');
    h = await pedir(puerto, 'POST', '/api/sniper/tokens', { cuerpo: { nombre: 'VPS de prueba 2' } });
    assert.equal(h.status, 201);
    assert.match(h.json.token, /^hbi_/);
    const idTk2 = h.json.id;
    h = await pedir(puerto, 'DELETE', `/api/sniper/tokens/${idTk2}`);
    assert.equal(h.status, 409, 'un token activo no se elimina');
    await pedir(puerto, 'POST', `/api/sniper/tokens/${idTk2}/revocar`, { cuerpo: {} });
    h = await pedir(puerto, 'DELETE', `/api/sniper/tokens/${idTk2}`);
    assert.deepEqual([h.status, h.json.borrados], [200, 1]);
    h = await pedir(puerto, 'POST', '/api/sniper/tokens/borrar-revocados', { cuerpo: {} });
    assert.deepEqual([h.status, h.json.borrados], [200, 0]);
    h = await pedir(puerto, 'POST', '/api/sniper/tokens', { cuerpo: { nombre: 'VPS de prueba 3' } });
    const idTk3 = h.json.id;
    await pedir(puerto, 'POST', `/api/sniper/tokens/${idTk3}/revocar`, { cuerpo: {} });
    h = await pedir(puerto, 'GET', `/api/sniper/tokens/limpieza?ids=${idTk3}`);
    assert.deepEqual([h.status, h.json.disponible, h.json.kekos, h.json.tokens.map((t) => t.nombre)], [200, true, [], ['VPS de prueba 3']]);
    h = await pedir(puerto, 'DELETE', `/api/sniper/tokens/${idTk3}?limpieza=1`);
    assert.deepEqual([h.status, h.json.borrados, h.json.limpieza], [200, 1, true]);
    ok('crear, revocar y eliminar tokens desde la API de la app');
    // Los tokens del widget del iPhone (migracion 26): crear, ver y revocar (= borrar) desde Ajustes.
    h = await pedir(puerto, 'GET', '/api/widget/tokens');
    assert.deepEqual([h.status, h.json], [200, { disponible: true, periodos: true, tokens: [] }]);
    h = await pedir(puerto, 'POST', '/api/widget/tokens', { cuerpo: { nombre: '   ' } });
    assert.deepEqual([h.status, /nombre/.test(h.json.error)], [400, true]);
    h = await pedir(puerto, 'POST', '/api/widget/tokens', { cuerpo: { nombre: '  iPhone de casa ' + 'x'.repeat(80) } });
    const nuevoWid = h.json;
    assert.deepEqual([h.status, nuevoWid.nombre.length, nuevoWid.nombre.startsWith('iPhone de casa'), nuevoWid.revocado, nuevoWid.ultimo_uso], [201, 60, true, false, null]);
    assert.match(nuevoWid.token, /^hbw_[\w-]{43}$/);
    assert.equal(nuevoWid.prefijo, nuevoWid.token.slice(0, 12));
    const leeWid = () => clienteA.comoAnon().rpc('resumen_widget', { p_token: nuevoWid.token, p_zona: 'America/Bogota' });
    const rWid = await leeWid();
    assert.equal(rWid.error, null, JSON.stringify(rWid.error));
    assert.equal(rWid.data.v, 1, 'el token creado en la app ya lee el resumen');
    h = await pedir(puerto, 'GET', '/api/widget/tokens');
    assert.deepEqual([h.json.tokens.length, h.json.tokens[0].id, Boolean(h.json.tokens[0].ultimo_uso)], [1, nuevoWid.id, true], 'y la tarjeta ve que leyo');
    assert.deepEqual(Object.keys(h.json.tokens[0]).sort(), ['creado_en', 'id', 'nombre', 'prefijo', 'revocado', 'ultimo_uso'], 'ni el token ni su huella vuelven a salir');
    h = await pedir(puerto, 'GET', '/api/sniper/tokens');
    assert.ok(!h.json.some((t) => t.prefijo === nuevoWid.prefijo), 'no se mezcla con los de los Snipers');
    h = await pedir(puerto, 'DELETE', `/api/widget/tokens/${nuevoWid.id}`);
    assert.equal(h.status, 409, 'uno activo no se quita sin revocarlo');
    const segundoWid = (await pedir(puerto, 'POST', '/api/widget/tokens', { cuerpo: { nombre: 'iPad' } })).json;
    h = await pedir(puerto, 'POST', `/api/widget/tokens/${nuevoWid.id}/revocar`, { cuerpo: {} });
    assert.deepEqual([h.status, h.json], [200, { revocado: true }]);
    assert.equal((await leeWid()).error.code, 'PT401', 'revocado: deja de leer al instante');
    for (const [m, ruta] of [['POST', '/revocar'], ['DELETE', '']]) assert.equal((await pedir(puerto, m, `/api/widget/tokens/${nuevoWid.id}${ruta}`, m === 'POST' ? { cuerpo: {} } : undefined)).status, 404);
    h = await pedir(puerto, 'POST', `/api/widget/tokens/${segundoWid.id}/revocar`, { cuerpo: {} });
    assert.deepEqual([h.status, h.json], [200, { revocado: true }]);
    assert.equal((await clienteA.comoAnon().rpc('resumen_widget', { p_token: segundoWid.token, p_zona: 'UTC' })).error.code, 'PT401');
    h = await pedir(puerto, 'GET', '/api/widget/tokens');
    assert.deepEqual(h.json, { disponible: true, periodos: true, tokens: [] }, 'al revocarlos salen de la lista, tambien el ultimo');
    // Uno revocado desde el SQL Editor se queda en la lista hasta que se quita.
    const viejoWid = (await pedir(puerto, 'POST', '/api/widget/tokens', { cuerpo: { nombre: 'Viejo' } })).json;
    await clienteA.pg.query('update public.tokens_widget set revocado = true where id = $1', [viejoWid.id]);
    h = await pedir(puerto, 'GET', '/api/widget/tokens');
    assert.deepEqual(h.json.tokens.map((t) => [t.nombre, t.revocado]), [['Viejo', true]]);
    h = await pedir(puerto, 'DELETE', `/api/widget/tokens/${viejoWid.id}`);
    assert.deepEqual([h.status, h.json], [200, { borrados: 1 }]);
    // Lo que copia el asistente: las migraciones opcionales y el script.
    for (const o of OPCIONALES) { h = await pedir(puerto, 'GET', '/api/instalacion/sql/' + o.archivo); assert.deepEqual([h.status, h.json.sql], [200, fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', o.archivo), 'utf8')]); }
    assert.equal((await pedir(puerto, 'GET', '/api/instalacion/sql/..%2F..%2Fpackage.json')).status, 404);
    h = await pedir(puerto, 'GET', '/api/widget/script');
    assert.deepEqual([h.status, h.json.script], [200, fs.readFileSync(path.join(__dirname, 'widget', 'HabboInventario.js'), 'utf8')]);
    h = await pedir(puerto, 'GET', '/api/widget/tokens');
    assert.deepEqual(h.json, { disponible: true, periodos: true, tokens: [] });
    ok('tokens del widget desde la API de la app: se crea y lee al momento, se ve cuando leyo, no se vuelve a mostrar ni se mezcla con los de los Snipers; al revocarlo deja de leer y sale de la lista, menos el ultimo, que queda como revocado');
    h = await pedir(puerto, 'POST', '/api/kekos', { cuerpo: { nombre: 'Bodega de Ana' } });
    assert.equal(h.status, 201);
    h = await pedir(puerto, 'GET', '/api/kekos');
    const bodegaAna = h.json.kekos.find((k) => k.nombre === 'Bodega de Ana');
    assert.ok(h.json.disponible && bodegaAna && bodegaAna.origen === 'manual');
    h = await pedir(puerto, 'POST', '/api/kekos', { cuerpo: { nombre: 'bodega de ana' } });
    assert.equal(h.status, 409);
    h = await pedir(puerto, 'PUT', `/api/kekos/${bodegaAna.id}`, { cuerpo: { nombre: 'Bodega Ana' } });
    assert.equal(h.json.nombre, 'Bodega Ana');
    h = await pedir(puerto, 'POST', '/api/kekos/asignar', { cuerpo: { hacia: 'Bodega Ana', items: [{ furni_id: 1, cantidad: 0 }] } });
    assert.equal(h.status, 400);
    h = await pedir(puerto, 'DELETE', `/api/kekos/${bodegaAna.id}`);
    assert.equal(h.status, 200);
    ok('kekos desde la API de la app: crear, repetido 409, renombrar, validar lo que se asigna y borrar');

    const sinSesion = await crearApp({ dirDatos: dir, clienteFijo: clienteA.comoAnon(), iniciarCatalogo: false, log: () => {} });
    const s2 = http.createServer(sinSesion.app).listen(0, '127.0.0.1');
    await new Promise((res2) => s2.once('listening', res2));
    h = await pedir(s2.address().port, 'GET', '/api/resumen');
    assert.equal(h.status, 401);
    assert.equal(h.json.codigo, 'SIN_SESION');
    ok('sin sesion, la API de datos responde 401 SIN_SESION (la app muestra el acceso)');

    // ── Asistente de configuracion: que migraciones tiene la base, solo con la clave publica ──
    const archivosMig = fs.readdirSync(path.join(__dirname, '..', 'supabase', 'migrations')).filter((x) => x.endsWith('.sql')).sort();
    const todasMig = archivosMig.splice(0);
    assert.deepEqual([...MIGRACIONES, ...OPCIONALES].map((m) => m.archivo).sort(), todasMig, 'cada migracion de supabase/migrations tiene su sonda en backend/services/instalacion.js');
    archivosMig.push(...MIGRACIONES.map((m) => m.archivo));
    assert.deepEqual(archivosMig, [...archivosMig].sort(), 'en orden');
    // Ninguna obligatoria puede exigir una opcional: quien no la corrio se quedaria sin poder instalar la siguiente.
    for (const m of MIGRACIONES) {
      const sqlM = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', m.archivo), 'utf8');
      for (const o of OPCIONALES) assert.ok(!sqlM.includes(o.archivo.replace('.sql', '')), m.archivo + ' no puede depender de ' + o.archivo);
    }
    const instalacion = crearServicioInstalacion();
    const filasBase = async () => (await clienteA.pg.query('select (select count(*) from public.compras) + (select count(*) from public.eventos_sniper) as n')).rows[0].n;
    const filasAntes = await filasBase();
    let estMig = await instalacion.comprobar(clienteA.comoAnon());
    assert.deepEqual([estMig.instaladas, estMig.completa, estMig.siguiente, estMig.error], [archivosMig.length, true, null, null]);
    assert.equal(await filasBase(), filasAntes, 'las sondas no escriben nada');
    for (const [desde, instaladas] of [['00000000000000', 0], ['20260928000000', 1], ['20260930000000', 3], ['20261005000000', 8]]) {
      const parcial = await crearClienteLocal({ omitir: todasMig.filter((x) => x >= desde) });
      estMig = await instalacion.comprobar(parcial.comoAnon());
      assert.deepEqual([estMig.instaladas, estMig.siguiente, estMig.completa], [instaladas, archivosMig[instaladas], false], `base sin ${desde} y posteriores`);
      assert.deepEqual(estMig.migraciones.map((m) => m.instalada), archivosMig.map((_, i) => i < instaladas));
      await parcial.cerrar();
    }
    h = await pedir(s2.address().port, 'GET', '/api/instalacion');
    assert.deepEqual([h.status, h.json.completa, h.json.total], [200, true, archivosMig.length]);
    h = await pedir(s2.address().port, 'GET', '/api/instalacion/sql/' + archivosMig[0]);
    assert.ok(h.status === 200 && /create table/i.test(h.json.sql));
    h = await pedir(s2.address().port, 'GET', '/api/instalacion/sql/' + encodeURIComponent('../../package.json'));
    assert.equal(h.status, 404);
    // Los SQL de la limpieza de fantasmas (v1.10.1): solo los tres de la lista, y van en el instalador.
    for (const archivo of ['1-revisar.sql', '2-limpiar.sql', '3-deshacer.sql']) {
      h = await pedir(s2.address().port, 'GET', '/api/fantasmas/sql/' + archivo);
      assert.deepEqual([h.status, h.json.sql], [200, fs.readFileSync(path.join(__dirname, 'limpiar-fantasmas', archivo), 'utf8')], archivo);
    }
    for (const otro of ['comprobar-huella.sql', encodeURIComponent('../verificar.js'), encodeURIComponent('../../package.json')]) {
      h = await pedir(s2.address().port, 'GET', '/api/fantasmas/sql/' + otro);
      assert.equal(h.status, 404, otro);
    }
    assert.ok(require('../package.json').build.files.includes('scripts/limpiar-fantasmas/[1-3]-*.sql'), 'los SQL de la limpieza van en el instalador');
    s2.close();
    ok(`asistente: detecta que migraciones faltan con la clave publica (0 en un proyecto recien creado, 1, 3, 8 y ${archivosMig.length} de ${archivosMig.length}) sin escribir nada; copia el SQL sin sesion y solo de supabase/migrations`);

    // ── Ventas del Sniper desde la API de la app y en vivo ──
    h = await pedir(puerto, 'GET', '/api/ventas-por-asignar');
    assert.deepEqual([h.status, h.json.disponible, h.json.ventas], [200, true, []]);
    h = await pedir(puerto, 'POST', '/api/ventas-por-asignar/abc/aplicar', { cuerpo: {} });
    assert.equal(h.status, 400);
    h = await pedir(puerto, 'POST', '/api/ventas-por-asignar/999999/aplicar', { cuerpo: { lote_id: 0 } });
    assert.equal(h.status, 400, 'un lote invalido');
    h = await pedir(puerto, 'POST', '/api/ventas-por-asignar/999999/descartar', { cuerpo: {} });
    assert.deepEqual([h.status, /no existe/.test(h.json.error)], [404, true]);
    // Una rafaga con una venta casada y otra por asignar: la interfaz recibe el aviso de eventos y el servidor publica `ventas`.
    const tkEnVivo = await negocio.crearToken('VPS ventas en vivo');
    const sVivo = 990777;
    await sniper([{ tipo_evento: 'compra', id_externo: 'vivo_c', sprite_id: sVivo, cantidad: 2, precio: 100, hotel: 'es' },
      { tipo_evento: 'publicar', id_externo: 'vivo_p', sprite_id: sVivo, cantidad: 2, precio_lista: 150, hotel: 'es', fecha: Date.now() - 60000 }], tkEnVivo.token);
    await new Promise((res) => setTimeout(res, 1200));
    const avisoEvVivo = esperarEvento(puerto, 'eventos-sniper');
    const avisoVentas = esperarEvento(puerto, 'ventas');
    await new Promise((res) => setTimeout(res, 150));
    await sniper([{ tipo_evento: 'venta', id_externo: 'vivo_v1', hotel: 'es', keko: 'KekoVivo', sprite_id: sVivo, precio: 150, fecha: Date.now() },
      { tipo_evento: 'venta', id_externo: 'vivo_v2', hotel: 'es', keko: 'KekoVivo', sprite_id: 990778, precio: 40, fecha: Date.now() }], tkEnVivo.token);
    const [evVivo, evVentas] = await Promise.all([avisoEvVivo, avisoVentas]);
    assert.equal(evVivo.ventas, 2, 'el aviso de eventos cuenta las ventas');
    assert.deepEqual([evVentas.avisos.length, evVentas.avisos[0].titulo, evVentas.avisos[0].destino],
      [1, 'Vendido en KekoVivo: 2 ventas', { vista: 'inventario', filtro: 'por_asignar', keko: 'KekoVivo' }]);
    assert.equal(evVentas.avisos[0].cuerpo, '1 × Sprite 990777 (suelo) · +' + (150 - comision.calcularComision(150) - 100) + ' c de ganancia · 1 quedó por asignar');
    h = await pedir(puerto, 'GET', '/api/ventas-por-asignar');
    assert.deepEqual(h.json.ventas.map((v) => [v.keko, v.sprite_id, v.causa]), [['KekoVivo', 990778, 'sin_furni']]);
    ok('ventas del Sniper en la app: la API de la bandeja (lista, valida y responde 404); una rafaga de ventas llega en vivo y el servidor publica un aviso por keko con lo vendido y lo que quedo por asignar');

    // ── Lo que vuelve del Mercadillo, desde la API de la app y en vivo ──
    h = await pedir(puerto, 'POST', '/api/auditoria/regreso', { cuerpo: { furni_id: 1 } });
    assert.deepEqual([h.status, /Falta el keko/.test(h.json.error)], [400, true]);
    h = await pedir(puerto, 'POST', '/api/auditoria/regreso', { cuerpo: { keko: 'KekoReg', furni_id: 'x' } });
    assert.equal(h.status, 400, 'un furni invalido');
    h = await pedir(puerto, 'POST', '/api/auditoria/regreso', { cuerpo: { keko: 'KekoReg', furni_id: 1, cantidad: 0 } });
    assert.equal(h.status, 400, 'una cantidad invalida');
    const tkReg = await negocio.crearToken('VPS regresos en vivo');
    const fotoReg = (inventario) => anon.rpc('auditar_inventario', { token_sniper: tkReg.token, keko: 'KekoReg', hotel: 'es', inventario });
    assert.equal((await fotoReg([])).error, null);
    const sReg = 990779;
    const pubRegVivo = (await sniper([{ tipo_evento: 'compra', id_externo: 'reg_vivo_c', sprite_id: sReg, cantidad: 3, precio: 100, hotel: 'es' },
      { tipo_evento: 'publicar', id_externo: 'reg_vivo_p1', sprite_id: sReg, cantidad: 1, precio_lista: 150, hotel: 'es', fecha: Date.now() - 2 * 3600000 },
      { tipo_evento: 'publicar', id_externo: 'reg_vivo_p2', sprite_id: sReg, cantidad: 1, precio_lista: 150, hotel: 'es', fecha: Date.now() - 3600000 }], tkReg.token)).data;
    // La primera se publico hace 8 dias (desde la migracion 23 un publicar atrasado que llega despues de una foto se ignora).
    await clienteA.pg.query("update public.compras set publicado_en = now() - interval '8 days' where id = $1", [pubRegVivo.eventos[1].lotes[0].lote_id]);
    await new Promise((res) => setTimeout(res, 1200));
    // La foto trae 2 de mas: la caducada vuelve sola y llega el aviso; la de hace 1 h se queda (sobrante en la Auditoria).
    const avisoEvReg = esperarEvento(puerto, 'eventos-sniper');
    const avisoReg = esperarEvento(puerto, 'regresos');
    await new Promise((res) => setTimeout(res, 150));
    const fReg = (await fotoReg([{ sprite_id: sReg, cantidad: 3 }])).data;
    assert.deepEqual([fReg.regresos.length, fReg.regresos[0].cantidad, fReg.resumen.sobrantes], [1, 1, 1]);
    const [evReg2, evRegresos] = await Promise.all([avisoEvReg, avisoReg]);
    assert.deepEqual([evReg2.regresos, evReg2.recuperaciones], [1, 0], 'el aviso de eventos separa lo que volvio solo de lo que retiro el Sniper');
    assert.deepEqual([evRegresos.avisos.length, evRegresos.avisos[0].titulo, evRegresos.avisos[0].cuerpo, evRegresos.avisos[0].destino],
      [1, 'Volvió del Mercadillo en KekoReg', '1 × Sprite 990779 (suelo): su oferta caducó sin venderse. Ya está en Comprado, listo para publicarlo otra vez.',
        { vista: 'inventario', filtro: 'comprado', keko: 'KekoReg', lotes: fReg.regresos[0].lotes.map((x) => x.hacia_lote) }]);
    // «Volvió del Mercadillo» desde la Auditoria: la de hace 1 h, con el sobrante que queda; despues, sin prueba.
    h = await pedir(puerto, 'POST', '/api/auditoria/regreso', { cuerpo: { keko: 'KekoReg', furni_id: fReg.regresos[0].furni_id } });
    assert.deepEqual([h.status, h.json.cantidad, h.json.keko], [200, 1, 'KekoReg']);
    h = await pedir(puerto, 'POST', '/api/auditoria/regreso', { cuerpo: { keko: 'KekoReg', furni_id: fReg.regresos[0].furni_id } });
    assert.deepEqual([h.status, /no tiene unidades de más/.test(h.json.error)], [409, true], 'sin sobrante en la foto, sin prueba');
    // Una retirada que vio el Sniper (recuperar) no es un regreso: no hay aviso de regresos.
    await sniper([{ tipo_evento: 'publicar', id_externo: 'reg_vivo_p3', sprite_id: sReg, cantidad: 1, precio_lista: 150, hotel: 'es', fecha: Date.now() - 60000 }], tkReg.token);
    await new Promise((res) => setTimeout(res, 1200));
    const avisoEvRec = esperarEvento(puerto, 'eventos-sniper');
    const sinRegreso = rechaza(esperarEvento(puerto, 'regresos', 2000), /No llego el evento regresos/);
    await new Promise((res) => setTimeout(res, 150));
    await sniper([{ tipo_evento: 'recuperar', id_externo: 'reg_vivo_r', sprite_id: sReg, cantidad: 1, hotel: 'es' }], tkReg.token);
    assert.deepEqual([(await avisoEvRec).recuperaciones, (await avisoEvRec).regresos], [1, 0]);
    await sinRegreso;
    ok('lo que vuelve del Mercadillo en la app: «Volvió del Mercadillo» desde la API (valida y, sin la prueba de la foto, 409); lo que vuelve solo llega en vivo con un aviso por keko que abre Comprado; una retirada del Sniper no es un regreso');

    // ── El precio de lo publicado en un keko manual, desde la API de la app ──
    h = await pedir(puerto, 'POST', '/api/furnis/1/precio', { cuerpo: { precio_lista: 150, precio: 160 } });
    assert.deepEqual([h.status, /Elige el keko/.test(h.json.error)], [400, true]);
    h = await pedir(puerto, 'POST', '/api/furnis/1/precio', { cuerpo: { keko: 'KekoPrecio', precio_lista: 150, precio: 0 } });
    assert.equal(h.status, 400, 'un precio invalido');
    h = await pedir(puerto, 'POST', '/api/compras/999999/precio', { cuerpo: { precio: 160 } });
    assert.equal(h.status, 404, 'un lote que no existe');
    await negocio.crearKeko('KekoPrecio');
    const lPrecio = await negocio.crearCompra({ nombre: 'Cara con Cicatrices', cantidad: 2, precio_compra: 30, keko: 'KekoPrecio' });
    await negocio.publicarLote(lPrecio.id, { precio_lista: 45 });
    h = await pedir(puerto, 'POST', '/api/compras/' + lPrecio.id + '/precio', { cuerpo: { precio: 50, cantidad: 1 } });
    assert.deepEqual([h.status, h.json.cantidad, h.json.lotes.length, h.json.lotes[0].dividido_de], [200, 1, 1, lPrecio.id]);
    h = await pedir(puerto, 'POST', '/api/furnis/' + lPrecio.furni_id + '/precio', { cuerpo: { keko: 'KekoPrecio', precio_lista: 45, precio: 50 } });
    assert.deepEqual([h.status, h.json.cantidad, h.json.lotes[0].lote_id], [200, 1, lPrecio.id]);
    ok('el precio de lo publicado en un keko manual desde la API: valida el keko y el precio, 404 sin el lote, y cambia una parte de un lote (se divide) o las unidades de un furni');

    h = await pedir(puerto, 'GET', '/api/icono/clothing_r26_scarface');
    if (h.status === 200) ok(`icono PNG servido desde cache (${h.bytes} bytes)`);
    else console.log('  --  icono no descargado (¿sin internet?), se omite');
  } finally {
    server.close();
    await cerrar();
  }

  console.log(`\n${pasos} verificaciones correctas.\n`);
}

// Un fallo termina el proceso: si una prueba corta a mitad, algun servidor de prueba
// queda escuchando y la suite parecia colgada en vez de avisar.
main().catch((e) => { console.error('\nFALLO: ' + (e && e.stack || e)); process.exit(1); });
