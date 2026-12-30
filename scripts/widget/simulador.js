// scripts/widget/simulador.js — un Scriptable de mentira para probar HabboInventario.js sin un iPhone.
//
// Ejecuta el script TAL CUAL, con las piezas de Scriptable que usa (y ninguna mas), y anota todo lo
// que hace: peticiones, avisos, llavero, archivos y registro. No sale a internet: cada peticion la
// responde `red`. No dibuja: guarda las piezas del widget para poder leer sus textos. Lo usa
// scripts/verificar.js; no va en el instalador.
//
//   const m = await simular(ruta, { red, llavero, parametros, respuestas, tamaño, toque, sinBotones, ahora, archivos, pantalla })
//     red         async (peticion) => { estado, json } | { estado, imagen } | { sinRed: true }
//     llavero     { clave: valor } ya guardado · parametros: los de la direccion que lo abrio
//     respuestas  que se elige en cada aviso, en orden: el numero del boton (-1 = cancelar) o { campos: [...] }
//     tamaño      'large' | 'medium' | 'small' si corre como widget; sin el, corre dentro de la app
//     toque       el id del boton del widget que se toco · sinBotones: un Scriptable viejo, que no los permite
//   m.avisos, m.peticiones, m.llavero, m.archivos, m.registro, m.widget, m.presentado, m.textos(widget), m.botones(widget)

const fs = require('fs'); const AF = Object.getPrototypeOf(async function () {}).constructor;
function mundo(o) {
  const m = { peticiones: [], avisos: [], registro: [], llavero: new Map(Object.entries(o.llavero || {})), archivos: o.archivos || new Map(), widget: null, presentado: null, respuestas: (o.respuestas || []).slice() };
  class Color { constructor(hex, alpha = 1) { if (!/^#[0-9A-Fa-f]{6}$/.test(hex)) throw new Error('Color ' + hex); this.hex = hex; this.alpha = alpha; } static dynamic(claro, oscuro) { if (!(claro instanceof Color && oscuro instanceof Color)) throw new Error('Color.dynamic'); const c = new Color(o.claro ? claro.hex : oscuro.hex, claro.alpha); c.dos = true; return c; } }
  const F = (peso) => (n) => { if (!(n > 0)) throw new Error('Font ' + n); return { n, peso }; };
  const Font = { systemFont: F(400), semiboldSystemFont: F(600), boldSystemFont: F(700) };
  class Size { constructor(w, h) { this.width = w; this.height = h; } } class Rect { constructor(x, y, w, h) { Object.assign(this, { x, y, w, h }); if (![x, y, w, h].every(Number.isFinite)) throw new Error('Rect ' + [x, y, w, h]); } }
  class DrawContext { drawImageInRect(im, r) { if (!im || !(r instanceof Rect)) throw new Error('drawImageInRect'); } getImage() { return { src: 'dibujo' }; } }
  const medida = (n, que) => { if (!(Number.isFinite(n) && n >= 0)) throw new Error(que + ' ' + n); };
  const Data = { fromBase64String: (s) => ({ toRawString: () => Buffer.from(s, 'base64').toString('utf8'), b64: s }) }, Image = { fromData: (d) => ({ src: 'data:image/png;base64,' + d.b64 }) };
  class Pieza { constructor() { this.hijos = []; this.vertical = false; this.al = 'flex-start'; this.pad = [0, 0, 0, 0]; }
    addStack() { const s = new Pieza(); this.hijos.push(s); return s; } addText(t) { if (typeof t !== 'string') throw new Error('addText'); const x = { texto: t }; this.hijos.push(x); return x; } addImage(i) { if (!i) throw new Error('addImage'); const x = { imagen: i, imageOpacity: 1 }; this.hijos.push(x); return x; } addSpacer(n) { if (n !== undefined) medida(n, 'addSpacer'); this.hijos.push({ hueco: n }); }
    layoutVertically() { this.vertical = true; } layoutHorizontally() { this.vertical = false; } centerAlignContent() { this.al = 'center'; } bottomAlignContent() { this.al = 'flex-end'; } setPadding(...p) { p.forEach((n) => medida(n, 'setPadding')); this.pad = p; } }
  if (!o.sinBotones) Pieza.prototype.setAction = function (nombre, accion) { if (typeof nombre !== 'string' || !accion || !accion.id) throw new Error('setAction'); this.boton = { nombre, id: accion.id }; };
  class ListWidget extends Pieza { constructor() { super(); this.vertical = true; } async presentLarge() { m.presentado = this; } }
  m.textos = (w) => { const r = []; (function ve(p) { p.hijos.forEach((x) => x instanceof Pieza ? ve(x) : 'texto' in x && r.push(x.texto)); })(w); return r; };
  m.botones = (w) => { const r = []; (function ve(p) { if (p.boton) r.push({ ...p.boton, marcado: p.hijos.some((x) => x instanceof Pieza && !!x.backgroundColor) }); p.hijos.forEach((x) => x instanceof Pieza && ve(x)); })(w); return r; };
  class Request { constructor(u) { this.url = u; this.method = 'GET'; this.headers = {}; }
    async _ir() { m.peticiones.push({ url: this.url, method: this.method, headers: this.headers, body: this.body }); const r = await o.red(this); if (r.sinRed) throw new Error('The Internet connection appears to be offline.'); this.response = { statusCode: r.estado }; return r; }
    async loadJSON() { const r = await this._ir(); if (typeof r.json === 'string') throw new Error('The data couldn’t be read'); return JSON.parse(JSON.stringify(r.json)); } async loadImage() { const r = await this._ir(); if (!r.imagen) throw new Error('No image'); return { src: r.imagen }; } }
  class Alert { constructor() { this.campos = []; this.acciones = []; } addTextField(p, t) { this.campos.push({ p, t }); } addSecureTextField(p, t) { this.campos.push({ p, t, oculto: true }); } addAction(a) { this.acciones.push(a); } addDestructiveAction(a) { this.acciones.push(a); } addCancelAction(a) { this.cancelar = a; }
    async _sale(tipo) { const r = m.respuestas.length ? m.respuestas.shift() : -1; m.avisos.push({ tipo, titulo: this.title, mensaje: this.message, campos: this.campos, acciones: this.acciones, cancelar: this.cancelar, elige: r }); if (r && r.campos) { this.v = r.campos; return r.accion || 0; } return r; } presentAlert() { return this._sale('aviso'); } presentSheet() { return this._sale('hoja'); } textFieldValue(i) { return (this.v || [])[i] || ''; } }
  const Keychain = { contains: (k) => m.llavero.has(k), get: (k) => { if (!m.llavero.has(k)) throw new Error('Keychain'); return m.llavero.get(k); }, set: (k, v) => { if (typeof v !== 'string') throw new Error('Keychain.set'); m.llavero.set(k, v); }, remove: (k) => m.llavero.delete(k) };
  const A = m.archivos, FileManager = { local: () => ({ libraryDirectory: () => '/lib', documentsDirectory: () => '/doc', joinPath: (a, b) => a + '/' + b, fileExists: (r) => A.has(r), readString: (r) => A.get(r), writeString: (r, t) => A.set(r, t), writeImage: (r, i) => A.set(r, i), readImage: (r) => A.get(r), remove: (r) => A.delete(r) }) };
  const reloj = o.ahora ? class extends Date { constructor(...a) { if (a.length) super(...a); else super(o.ahora); } static now() { return +new Date(o.ahora); } } : Date;
  const g = { Color, Font, Size, Rect, DrawContext, Data, Image, ListWidget, Request, Alert, Keychain, FileManager, Date: reloj, Device: { screenSize: () => new Size(o.pantalla || 393, 852) }, args: { queryParameters: o.parametros || {}, widgetAction: o.toque ? { id: o.toque } : null }, URLScheme: { parameter: (n) => (o.parametros || {})[n], allParameters: () => o.parametros || {} },
    config: { runsInWidget: !!o.tamaño, widgetFamily: o.tamaño || null, runsInApp: !o.tamaño }, Script: { name: () => 'HabboInventario', setWidget: (w) => { m.widget = w; }, complete: () => { m.fin = true; } }, console: { log: (x) => m.registro.push(String(x)), warn: (x) => m.registro.push(String(x)), error: (x) => m.registro.push(String(x)) } };
  m.correr = async (ruta) => { await new AF(...Object.keys(g), fs.readFileSync(ruta, 'utf8'))(...Object.values(g)); return m; };
  return m;
}
const simular = (ruta, o) => mundo(o).correr(ruta);

module.exports = { simular };
