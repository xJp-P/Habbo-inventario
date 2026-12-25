// scripts/widget/simulador.js — un Scriptable de mentira para probar HabboInventario.js sin un iPhone.
//
// Ejecuta el script TAL CUAL, con las piezas de Scriptable que usa (y ninguna mas), y anota todo lo
// que hace: peticiones, avisos, llavero, archivos y registro. No sale a internet: cada peticion la
// responde `red`. No dibuja como un iPhone; `html` da una version aproximada para las imagenes de
// la guia. Lo usa scripts/verificar.js; no va en el instalador.
//
//   const m = await simular(ruta, { red, llavero, parametros, respuestas, tamaño, ahora, archivos, pantalla })
//     red         async (peticion) => { estado, json } | { estado, imagen } | { sinRed: true }
//     llavero     { clave: valor } ya guardado · parametros: los de la direccion que lo abrio
//     respuestas  que se elige en cada aviso, en orden: el numero del boton (-1 = cancelar) o { campos: [...] }
//     tamaño      'large' | 'medium' | 'small' si corre como widget; sin el, corre dentro de la app
//   m.avisos, m.peticiones, m.llavero, m.archivos, m.registro, m.widget, m.presentado, m.textos(widget)

const fs = require('fs'); const AF = Object.getPrototypeOf(async function () {}).constructor;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function mundo(o) {
  const m = { peticiones: [], avisos: [], registro: [], llavero: new Map(Object.entries(o.llavero || {})), archivos: o.archivos || new Map(), widget: null, presentado: null, respuestas: (o.respuestas || []).slice() };
  const css = (c) => { const h = c.hex.replace('#', ''); return `rgba(${[0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',')},${c.alpha})`; };
  class Color { constructor(hex, alpha = 1) { if (!/^#[0-9A-Fa-f]{6}$/.test(hex)) throw new Error('Color ' + hex); this.hex = hex; this.alpha = alpha; } }
  const F = (peso) => (n) => { if (!(n > 0)) throw new Error('Font ' + n); return { n, peso }; };
  const Font = { systemFont: F(400), semiboldSystemFont: F(600), boldSystemFont: F(700) };
  class Size { constructor(w, h) { this.width = w; this.height = h; } } class Rect { constructor(x, y, w, h) { Object.assign(this, { x, y, w, h }); if (![x, y, w, h].every(Number.isFinite)) throw new Error('Rect ' + [x, y, w, h]); } }
  class Path { constructor() { this.d = ''; } addRoundedRect(r, a, b) { this.d += `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${a}" ry="${b}" fill="COLOR"/>`; } }
  class DrawContext { constructor() { this.t = ''; } addPath(p) { this.p = p; } setFillColor(c) { this.c = c; } fillPath() { this.t += this.p.d.replace(/COLOR/g, css(this.c)); } drawImageInRect(im, r) { this.t += `<image href="${im.src}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`; } getImage() { return { src: 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${this.size.width} ${this.size.height}">${this.t}</svg>`) }; } }
  const SIM = { 'exclamationmark.circle.fill': '<circle cx="12" cy="12" r="11" fill="C"/><path d="M12 6v7M12 17v.5" stroke="#2b2a2d" stroke-width="2.6" stroke-linecap="round"/>', 'clock.fill': '<circle cx="12" cy="12" r="11" fill="C"/><path d="M12 6v6l4 2" stroke="#2b2a2d" stroke-width="2.4" fill="none" stroke-linecap="round"/>', 'tag.fill': '<path d="M2 3h10l10 10-9 9L2 12z" fill="C"/><circle cx="7" cy="8" r="2" fill="#2b2a2d"/>', 'checkmark.circle.fill': '<circle cx="12" cy="12" r="11" fill="C"/><path d="M7 12l4 4 7-8" stroke="#2b2a2d" stroke-width="2.4" fill="none"/>', 'dot.radiowaves.left.and.right': '<circle cx="12" cy="12" r="2.4" fill="C"/><path d="M7.5 7.5a6.4 6.4 0 000 9M16.500 7.5a6.4 6.4 0 010 9M4 4a11 11 0 000 16M20 4a11 11 0 010 16" stroke="C" stroke-width="2" fill="none" stroke-linecap="round"/>' };
  const SFSymbol = { named: (n) => { if (!SIM[n]) throw new Error('simbolo ' + n); return { applyFont() {}, image: { simbolo: n } }; } };
  const Data = { fromBase64String: (s) => ({ toRawString: () => Buffer.from(s, 'base64').toString('utf8'), b64: s }) }, Image = { fromData: (d) => ({ src: 'data:image/png;base64,' + d.b64 }) };
  class Pieza { constructor() { this.hijos = []; this.vertical = false; this.al = 'flex-start'; this.pad = [0, 0, 0, 0]; }
    addStack() { const s = new Pieza(); this.hijos.push(s); return s; } addText(t) { if (typeof t !== 'string') throw new Error('addText'); const x = { texto: t }; this.hijos.push(x); return x; } addImage(i) { if (!i) throw new Error('addImage'); const x = { imagen: i, imageOpacity: 1 }; this.hijos.push(x); return x; } addSpacer(n) { this.hijos.push({ hueco: n }); }
    layoutVertically() { this.vertical = true; } layoutHorizontally() { this.vertical = false; } centerAlignContent() { this.al = 'center'; } bottomAlignContent() { this.al = 'flex-end'; } setPadding(...p) { this.pad = p; } }
  class ListWidget extends Pieza { constructor() { super(); this.vertical = true; } async presentLarge() { m.presentado = this; } }
  class LinearGradient {}
  const html = (p) => { const v = p.vertical, s = p.size || {}; return `<div style="display:flex;flex-direction:${v ? 'column' : 'row'};align-items:${v ? 'flex-start' : p.al};gap:${p.spacing || 0}px;${s.width ? `width:${s.width}px;flex-shrink:0;` : 'min-width:0;' + (p.hijos.some((x) => 'hueco' in x && x.hueco == null) && !v ? 'align-self:stretch;width:100%;' : '')}${s.height ? `height:${s.height}px;` : ''}${p.backgroundColor ? 'background:' + css(p.backgroundColor) + ';' : ''}${p.cornerRadius ? `border-radius:${p.cornerRadius}px;overflow:hidden;` : ''}">` + p.hijos.map((x) => x instanceof Pieza ? html(x) : 'texto' in x ? `<span style="font-size:${x.font.n}px;font-weight:${x.font.peso};color:${css(x.textColor)};${x.lineLimit === 1 ? 'white-space:nowrap;' : ''}line-height:1.22">${esc(x.texto)}</span>` : 'hueco' in x ? `<i style="${x.hueco == null ? 'flex:1 1 0' : (v ? 'height' : 'width') + `:${x.hueco}px;flex-shrink:0`}"></i>` : x.imagen.simbolo ? `<svg viewBox="0 0 24 24" width="${x.imageSize.width}" height="${x.imageSize.height}" style="flex-shrink:0">${SIM[x.imagen.simbolo].replace(/"C"/g, '"' + css(x.tintColor) + '"')}</svg>` : `<img src="${x.imagen.src}" width="${x.imageSize.width}" height="${x.imageSize.height}" style="flex-shrink:0;opacity:${x.imageOpacity}">`).join('') + '</div>'; };
  m.html = (w, an, al) => { const g = w.backgroundGradient.colors.map(css).join(','), p = w.pad; return `<div class="w" style="width:${an}px;height:${al}px;border-radius:24px;overflow:hidden;box-sizing:border-box;padding:${p[0]}px ${p[3]}px ${p[2]}px ${p[1]}px;background:linear-gradient(${g})">` + html(w).replace('<div style="', '<div style="height:100%;width:100%;') + '</div>'; };
  m.textos = (w) => { const r = []; (function ve(p) { p.hijos.forEach((x) => x instanceof Pieza ? ve(x) : 'texto' in x && r.push(x.texto)); })(w); return r; };
  class Request { constructor(u) { this.url = u; this.method = 'GET'; this.headers = {}; }
    async _ir() { m.peticiones.push({ url: this.url, method: this.method, headers: this.headers, body: this.body }); const r = await o.red(this); if (r.sinRed) throw new Error('The Internet connection appears to be offline.'); this.response = { statusCode: r.estado }; return r; }
    async loadJSON() { const r = await this._ir(); if (typeof r.json === 'string') throw new Error('The data couldn’t be read'); return JSON.parse(JSON.stringify(r.json)); } async loadImage() { const r = await this._ir(); if (!r.imagen) throw new Error('No image'); return { src: r.imagen }; } }
  class Alert { constructor() { this.campos = []; this.acciones = []; } addTextField(p, t) { this.campos.push({ p, t }); } addSecureTextField(p, t) { this.campos.push({ p, t, oculto: true }); } addAction(a) { this.acciones.push(a); } addDestructiveAction(a) { this.acciones.push(a); } addCancelAction(a) { this.cancelar = a; }
    async _sale(tipo) { const r = m.respuestas.length ? m.respuestas.shift() : -1; m.avisos.push({ tipo, titulo: this.title, mensaje: this.message, campos: this.campos, acciones: this.acciones, cancelar: this.cancelar, elige: r }); if (r && r.campos) { this.v = r.campos; return r.accion || 0; } return r; } presentAlert() { return this._sale('aviso'); } presentSheet() { return this._sale('hoja'); } textFieldValue(i) { return (this.v || [])[i] || ''; } }
  const Keychain = { contains: (k) => m.llavero.has(k), get: (k) => { if (!m.llavero.has(k)) throw new Error('Keychain'); return m.llavero.get(k); }, set: (k, v) => { if (typeof v !== 'string') throw new Error('Keychain.set'); m.llavero.set(k, v); }, remove: (k) => m.llavero.delete(k) };
  const A = m.archivos, FileManager = { local: () => ({ libraryDirectory: () => '/lib', documentsDirectory: () => '/doc', joinPath: (a, b) => a + '/' + b, fileExists: (r) => A.has(r), readString: (r) => A.get(r), writeString: (r, t) => A.set(r, t), writeImage: (r, i) => A.set(r, i), readImage: (r) => A.get(r), remove: (r) => A.delete(r) }) };
  const reloj = o.ahora ? class extends Date { constructor(...a) { if (a.length) super(...a); else super(o.ahora); } static now() { return +new Date(o.ahora); } } : Date;
  const g = { Color, Font, Size, Rect, Path, DrawContext, SFSymbol, Data, Image, ListWidget, LinearGradient, Request, Alert, Keychain, FileManager, Date: reloj, Device: { screenSize: () => new Size(o.pantalla || 393, 852) }, args: { queryParameters: o.parametros || {} }, URLScheme: { parameter: (n) => (o.parametros || {})[n], allParameters: () => o.parametros || {} },
    config: { runsInWidget: !!o.tamaño, widgetFamily: o.tamaño || null, runsInApp: !o.tamaño }, Script: { name: () => 'HabboInventario', setWidget: (w) => { m.widget = w; }, complete: () => { m.fin = true; } }, console: { log: (x) => m.registro.push(String(x)), warn: (x) => m.registro.push(String(x)), error: (x) => m.registro.push(String(x)) } };
  m.correr = async (ruta) => { await new AF(...Object.keys(g), fs.readFileSync(ruta, 'utf8'))(...Object.values(g)); return m; };
  return m;
}
const simular = (ruta, o) => mundo(o).correr(ruta);

module.exports = { simular };
