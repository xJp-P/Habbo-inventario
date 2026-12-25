// public/js/core/portapapeles.js — copiar un texto y saber de verdad si se copio.
//
// En la app de escritorio, con el portapapeles del sistema (Electron); si no, con el del
// navegador; y si no deja, la copia clasica con un cuadro temporal. Resuelve true/false: quien
// copia algo que no se vuelve a mostrar (un token) no puede decir «copiado» si no lo hizo.

export function alPortapapeles(texto) {
  var clasica = function () {
    var area = document.createElement('textarea');
    area.value = texto; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.appendChild(area); area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    document.body.removeChild(area);
    return ok;
  };
  var electron = window.electronAPI && window.electronAPI.copiar;
  if (electron) return electron(texto).then(function () { return true; }, clasica);
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(texto).then(function () { return true; }, clasica);
  return Promise.resolve(clasica());
}
