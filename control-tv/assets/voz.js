'use strict';
// Convierte una frase en español en una orden. Devuelve null si no la entiende.
const limpiar = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[¿?¡!.,]/g, '').replace(/\s+/g, ' ').trim();
const NUM = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, quince: 15, veinte: 20, treinta: 30 };
function numero(s) {
  const d = s.match(/\d+/);
  if (d) return +d[0];
  for (const p of s.split(' ')) if (p in NUM) return NUM[p];
  return null;
}
function interpretar(frase) {
  const s = limpiar(frase);
  let m = frase.trim().match(/^(?:escribe|escribir|busca|buscar)\s+(.+)$/i);
  if (m) return { tipo: 'texto', valor: m[1] };
  if (/\b(silencio|silencia|mute|calla|callate|sin sonido)\b/.test(s)) return { tipo: 'silencio', valor: !/\b(quita|quitar|desactiva)\b/.test(s) };
  if (/\b(quita|activa|pon|regresa)\b.*\b(sonido|audio)\b/.test(s)) return { tipo: 'silencio', valor: false };
  if (/\b(hdmi)\b/.test(s)) return { tipo: 'hdmi', valor: numero(s) || 1 };
  m = s.match(/^(?:abre|abrir|abreme|lanza)\s+(?:la app de |la app |la aplicacion de |el |la )?(.+)$/);
  if (m) return { tipo: 'app', valor: m[1] };
  const sube = /\b(sube|subele|subir|aumenta|mas)\b/.test(s), baja = /\b(baja|bajale|bajar|menos|disminuye)\b/.test(s);
  if (/\b(volumen|sonido)\b/.test(s) || ((sube || baja) && !/\bcanal\b/.test(s))) {
    const n = numero(s);
    if (n !== null && (/\b(a|al|en)\s+(\d+|[a-z]+)( por ciento)?$/.test(s) || !(sube || baja))) return { tipo: 'volumen', valor: Math.min(100, n) };
    if (sube || baja) return { tipo: 'volumenPaso', valor: (sube ? 1 : -1) * Math.min(20, n || 2) };
  }
  if (/\bcanal\b/.test(s)) {
    const n = numero(s);
    if (n !== null) return { tipo: 'canal', valor: String(n) };
    return { tipo: 'boton', valor: /\b(anterior|baja|menos|atras)\b/.test(s) ? 'CHANNELDOWN' : 'CHANNELUP' };
  }
  m = s.match(/^(?:pon|ponme|ve a|entra a)\s+(?:la app de |la app |la aplicacion de |el |la )?(.+)$/);
  if (m && !/^(pausa|play|inicio|atras|ajustes|menu)$/.test(m[1])) return { tipo: 'app', valor: m[1] };
  if (/\b(apaga|apagala|apagar)\b/.test(s)) return { tipo: 'apagar' };
  if (/\b(enciende|encender|prende|prendela|enciendela)\b/.test(s)) return { tipo: 'encender' };
  for (const [r, b] of [
    [/\b(pausa|pausar|para|deten)\b/, 'PAUSE'], [/\b(play|reproduce|reproducir|continua|sigue)\b/, 'PLAY'],
    [/\b(adelanta|adelantar)\b/, 'FASTFORWARD'], [/\b(regresa la|retrocede|rebobina)\b/, 'REWIND'],
    [/\b(atras|regresa|volver|vuelve)\b/, 'BACK'], [/\b(inicio|home)\b/, 'HOME'], [/\b(ajustes|menu|configuracion)\b/, 'MENU'],
    [/\barriba\b/, 'UP'], [/\babajo\b/, 'DOWN'], [/\bizquierda\b/, 'LEFT'], [/\bderecha\b/, 'RIGHT'],
    [/\b(ok|okay|aceptar|acepta|selecciona|entra)\b/, 'ENTER'], [/\bsalir?\b/, 'EXIT'], [/\bsubtitulos\b/, 'CC'], [/\bguia\b/, 'GUIDE'],
  ]) if (r.test(s)) return { tipo: 'boton', valor: b };
  return null;
}
if (typeof module !== 'undefined') module.exports = { interpretar, limpiar };
