'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const el = (tag, txt, cls) => { const e = document.createElement(tag); if (txt) e.textContent = txt; if (cls) e.className = cls; return e; };

/* ---------- Datos guardados ---------- */
let tv = JSON.parse(localStorage.getItem('tv') || 'null'); // {ip, uuid, key, pin, macs, nombre, sinFirma}
const guardar = () => localStorage.setItem('tv', JSON.stringify(tv));

/* ---------- Conexión ---------- */
let sid = 0, principal = 0, puntero = 0, pedido = 0;
let listo = false, emparejando = false, visible = true, fallos = 0, reintento = 0, plazo = 0;
let potencia = null, volumen = null, mudo = false, appActual = '', apps = [], entradas = [];
let despertarHasta = 0, buscandoIp = false, huella = '';
const esperas = new Map(), iconos = new Map(), cola = [];

const encendida = () => listo && !['Power Off', 'Suspend', 'Active Standby'].includes(potencia?.state)
  && !/power off|active standby|suspend/i.test(potencia?.processing || '');

function conectar() {
  clearTimeout(reintento);
  if (!tv || !visible) return;
  soltar();
  pintar(Date.now() < despertarHasta ? 'Encendiendo…' : 'Conectando…');
  principal = ++sid;
  Android.open(principal, `wss://${tv.ip}:3001`, tv.pin || '');
}
function soltar() {
  const p = principal, q = puntero;
  principal = puntero = 0;
  listo = emparejando = false;
  potencia = null;
  clearTimeout(plazo);
  esperas.clear();
  if (p) Android.close(p);
  if (q) Android.close(q);
}
function limite(ms) {
  clearTimeout(plazo);
  const id = principal;
  plazo = setTimeout(() => { if (id === principal) Android.close(id); }, ms);
}
function enviar(tipo, uri, payload, cb) {
  const id = 'r' + (++pedido);
  if (cb) esperas.set(id, { cb, fijo: tipo === 'subscribe' });
  const msg = { id, type: tipo, payload: payload || {} };
  if (uri) msg.uri = 'ssap://' + uri;
  Android.send(principal, JSON.stringify(msg));
}
const pedir = (uri, payload, cb) => enviar('request', uri, payload, cb);
const seguir = (uri, cb) => enviar('subscribe', uri, {}, (p, error) => { if (!error) cb(p); });

// Las TV nuevas exigen este orden: saludo, datos del sistema y luego registro.
function saludar() {
  limite(12000);
  enviar('hello', '', {}, () => pedir('system/getSystemInfo', {}, p => {
    if (p?.modelName) tv.modelo = p.modelName;
    registrar();
  }));
}
function registrar() {
  const carga = JSON.parse(JSON.stringify(REGISTRO));
  if (tv.sinFirma) {
    const m = carga.manifest;
    m.permissions = [...new Set([...m.permissions, ...m.signed.permissions])];
    delete m.signatures; delete m.signed;
  }
  if (tv.key) carga['client-key'] = tv.key;
  limite(12000);
  const id = 'r' + (++pedido);
  esperas.set(id, { fijo: true, cb: (p, error, tipo) => {
    if (error) {
      esperas.delete(id);
      // El firmware reciente rechaza la solicitud firmada: se repite sin firma una sola vez.
      if (!emparejando && !tv.sinFirma) { tv.sinFirma = true; return registrar(); }
      tv.sinFirma = false;
      if (emparejando) { aviso('La TV no aceptó la conexión. Inténtalo otra vez.'); tv.pausa = true; }
      Android.close(principal);
    } else if (tipo === 'registered') {
      esperas.delete(id);
      tv.key = p['client-key'] || tv.key;
      tv.pin = huella;
      delete tv.pausa;
      guardar();
      alConectar();
    } else if (p?.pairingType === 'PROMPT') {
      emparejando = true;
      limite(65000);
      pintar('Acepta el aviso en la TV');
      aviso('En la pantalla de la TV elige “Sí” o “Aceptar”.', 8000);
    }
  } });
  Android.send(principal, JSON.stringify({ id, type: 'register', payload: carga }));
}
function alConectar() {
  clearTimeout(plazo);
  const nueva = emparejando;
  listo = true; emparejando = false; fallos = 0;
  seguir('com.webos.service.tvpower/power/getPowerState', p => {
    potencia = p;
    if (encendida()) despertarHasta = 0;
    pintar();
  });
  seguir('audio/getVolume', p => {
    const v = p.volumeStatus || p;
    if (typeof v.volume === 'number') volumen = v.volume;
    mudo = !!(v.muteStatus ?? v.muted ?? v.mute);
    pintar();
  });
  seguir('com.webos.applicationManager/getForegroundAppInfo', p => { appActual = p.appId || ''; marcar(); });
  seguir('com.webos.applicationManager/listLaunchPoints', p => { if (p.launchPoints) { apps = ordenar(p.launchPoints); pintarApps(); } });
  seguir('tv/getExternalInputList', p => { if (p.devices) { entradas = p.devices; pintarEntradas(); } });
  pedir('com.webos.service.connectionmanager/getinfo', {}, p => {
    const macs = [p?.wiredInfo?.macAddress, p?.wifiInfo?.macAddress].filter(m => /^([0-9a-f]{2}[:-]?){6}$/i.test(m || ''));
    if (macs.length) { tv.macs = macs.join(','); guardar(); }
  });
  abrirPuntero();
  pintar();
  if (nueva || vista === 'tv') ir('control');
  if (nueva) aviso('¡Listo! Tu TV quedó conectada.');
}
function abrirPuntero() {
  const p = principal;
  pedir('com.webos.service.networkinput/getPointerInputSocket', {}, (r, error) => {
    if (error || p !== principal) return error && aviso('La TV no dio permiso para los botones. Olvídala y conéctala de nuevo.');
    try {
      // Solo a la misma TV: la dirección la manda ella.
      const u = new URL(r.socketPath.replace(/^ws/, 'http'));
      if (u.hostname !== tv.ip) throw 0;
      puntero = ++sid;
      Android.open(puntero, r.socketPath, tv.pin);
    } catch { aviso('La TV respondió algo inesperado.'); }
  });
}
function fallo(razon) {
  const emp = emparejando;
  soltar();
  fallos++;
  if (!visible || !tv) return;
  if (razon === 'cert') { // Otro certificado: se olvida la clave y la TV vuelve a pedir permiso.
    delete tv.key; delete tv.pin; guardar();
    aviso('La TV cambió su seguridad. Hay que aceptarla de nuevo.');
  }
  if (tv.pausa || (emp && !tv.key)) {
    delete tv.pausa;
    pintar('Toca para conectar');
    return ir('tv');
  }
  pintar(Date.now() < despertarHasta ? 'Encendiendo…' : 'TV apagada o fuera de la red');
  if (fallos === 2 && tv.key && Date.now() > despertarHasta) { buscandoIp = true; Android.discover(); }
  reintento = setTimeout(conectar, Date.now() < despertarHasta ? 1500 : Math.min(1500 * fallos, 8000));
}

/* ---------- Eventos que llegan de Android ---------- */
window.onNative = (tipo, id, dato) => {
  if (tipo === 'open') {
    if (id === principal) { huella = dato; saludar(); }
    else if (id === puntero) vaciarCola();
  } else if (tipo === 'text' && id === principal) {
    let m; try { m = JSON.parse(dato); } catch { return; }
    const e = esperas.get(m.id);
    if (!e) return;
    if (!e.fijo) esperas.delete(m.id);
    const p = m.payload || {};
    e.cb(p, m.type === 'error' || p.returnValue === false ? (m.error || p.errorText || 'error') : null, m.type);
  } else if (tipo === 'close') {
    if (id === principal) fallo(dato);
    else if (id === puntero) { puntero = 0; if (listo) setTimeout(() => listo && !puntero && abrirPuntero(), 1000); }
  } else if (tipo === 'found') encontradas(JSON.parse(dato));
  else if (tipo === 'icon') { const f = iconos.get(id); iconos.delete(id); if (f && dato) f(dato); }
  else if (tipo === 'wake') { if (dato !== 'true') aviso('No pude mandar la señal. Revisa que el teléfono esté en el Wi‑Fi.'); }
  else if (tipo === 'voice') oir(dato);
  else if (tipo === 'novoice') aviso('Este teléfono no tiene reconocimiento de voz. Instala la app de Google.');
  else if (tipo === 'volume') paso(id);
  else if (tipo === 'back') { if (vista !== 'control' && (tv?.key)) ir('control'); else Android.exit(); }
  else if (tipo === 'pause') { visible = false; clearTimeout(reintento); soltar(); }
  else if (tipo === 'resume') { if (!visible) { visible = true; fallos = 0; conectar(); } }
};

/* ---------- Acciones ---------- */
// Si la conexión está volviendo (por ejemplo al cerrar el micrófono), la orden espera hasta 6 segundos.
function cuando(f) {
  if (listo && puntero && !cola.length) return f();
  if (!tv) { ir('tv'); return; }
  const t = Date.now();
  if (cola.length < 20) cola.push({ f, t });
  if (!principal) conectar();
  setTimeout(() => {
    const i = cola.findIndex(x => x.f === f);
    if (i >= 0) { cola.splice(i, 1); aviso('La TV no está conectada.'); }
  }, 6000);
}
function vaciarCola() { const c = cola.splice(0); c.forEach(x => x.f()); }
const crudo = s => cuando(() => Android.send(puntero, s));
const boton = n => crudo(`type:button\nname:${n}\n\n`);
function paso(d) {
  cuando(() => pedir(d > 0 ? 'audio/volumeUp' : 'audio/volumeDown', {}, (p, error) => { if (error) boton(d > 0 ? 'VOLUMEUP' : 'VOLUMEDOWN'); }));
}
const silenciar = v => cuando(() => pedir('audio/setMute', { mute: v }, (p, error) => { if (!error) { mudo = v; pintar(); } }));
const lanzar = a => cuando(() => pedir('system.launcher/launch', { id: a.id }, (p, error) => aviso(error ? `No pude abrir ${a.title}.` : `Abriendo ${a.title}`)));
const entrada = d => cuando(() => pedir('tv/switchInput', { inputId: d.id }, (p, error) => aviso(error ? `No pude cambiar a ${d.label}.` : d.label)));
const escribir = t => cuando(() => pedir('com.webos.service.ime/insertText', { text: t, replace: 0 }, (p, error) => { if (error) aviso('Primero abre un cuadro de texto en la TV.'); }));

function apagar() { cuando(() => { if (encendida()) { pedir('system/turnOff'); aviso('Apagando la TV'); } }); }
function encender() {
  if (!tv) return ir('tv');
  if (encendida()) {
    if (potencia?.state === 'Screen Off') pedir('com.webos.service.tvpower/power/turnOnScreen', { standbyMode: 'active' });
    return;
  }
  if (!tv.macs) return aviso('Enciéndela una vez con su control para que la app aprenda a prenderla.', 5000);
  despertarHasta = Date.now() + 40000;
  Android.wake(tv.macs, tv.ip);
  setTimeout(() => { if (!encendida() && Date.now() < despertarHasta) Android.wake(tv.macs, tv.ip); }, 3000);
  setTimeout(() => {
    if (!encendida() && visible) { aviso('No encendió. Activa “Encender con el móvil” en los ajustes de la TV.', 6000); pintar(); }
  }, 40500);
  if (listo) { pedir('system/turnOn'); pintar('Encendiendo…'); } else conectar();
}

function oir(frase) {
  const o = interpretar(frase);
  if (!o) return aviso(`No entendí: “${frase}”`);
  const n = o.valor;
  if (o.tipo === 'boton') { boton(n); aviso(`“${frase}”`); }
  else if (o.tipo === 'silencio') { silenciar(n); aviso(n ? 'Silencio' : 'Sonido activado'); }
  else if (o.tipo === 'volumen') { cuando(() => pedir('audio/setVolume', { volume: n })); aviso(`Volumen a ${n}`); }
  else if (o.tipo === 'volumenPaso') { for (let i = 0; i < Math.abs(n); i++) setTimeout(paso, i * 120, n); aviso(n > 0 ? 'Subiendo volumen' : 'Bajando volumen'); }
  else if (o.tipo === 'canal') { [...n].forEach((d, i) => setTimeout(boton, i * 250, d)); setTimeout(boton, n.length * 250 + 300, 'ENTER'); aviso(`Canal ${n}`); }
  else if (o.tipo === 'texto') escribir(n);
  else if (o.tipo === 'apagar') apagar();
  else if (o.tipo === 'encender') encender();
  else if (o.tipo === 'hdmi') cuando(() => {
    const d = entradas.find(e => limpiar(e.id + ' ' + e.label).replace(/[_\s]/g, '').includes('hdmi' + n));
    d ? entrada(d) : aviso(`No encontré HDMI ${n}.`);
  });
  else if (o.tipo === 'app') cuando(() => buscarApp(n, 10));
}
function buscarApp(nombre, intentos) {
  if (!apps.length && intentos) return setTimeout(buscarApp, 200, nombre, intentos - 1); // la lista llega después de conectar
  const c = s => limpiar(s).replace(/[^a-z0-9]/g, ''), q = c(nombre);
  const a = apps.find(x => c(x.title) === q) || apps.find(x => c(x.title).includes(q)) || apps.find(x => c(x.title).length > 2 && q.includes(c(x.title)));
  a ? lanzar(a) : aviso(`No encontré “${nombre}” en la TV.`);
}

/* ---------- Pantalla ---------- */
let vista = 'control', tAviso = 0;
function ir(v) {
  vista = v;
  $$('.vista').forEach(s => s.hidden = s.id !== 'v-' + v);
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.t === v));
  if (v === 'tv') { $('#guardada').hidden = !tv?.key; $('#tv-titulo').textContent = tv?.key ? 'Tu TV' : 'Conectar tu TV'; }
}
function aviso(t, ms = 2200) {
  const a = $('#aviso');
  a.textContent = t; a.classList.add('ver');
  clearTimeout(tAviso); tAviso = setTimeout(() => a.classList.remove('ver'), ms);
}
function pintar(texto) {
  const on = encendida();
  $('#estado').className = 'estado ' + (on ? 'ok' : principal ? 'esp' : '');
  $('#nombre').textContent = tv ? (tv.modelo ? 'LG ' + tv.modelo : 'TV LG') : 'Control TV';
  $('#texto').textContent = texto || (on ? (potencia?.state === 'Screen Off' ? 'Pantalla apagada' : 'Conectada')
    : listo ? (Date.now() < despertarHasta ? 'Encendiendo…' : 'TV apagada') : tv ? 'Sin conexión' : 'Elige tu TV');
  $('#vol').textContent = volumen ?? '–';
  $('#silencio').classList.toggle('on', mudo);
}
const PRIMERO = ['netflix', 'youtube', 'prime', 'disney', 'hbo', 'max', 'vix', 'xbox', 'spotify', 'apple tv'];
function ordenar(l) {
  const r = a => { const i = PRIMERO.findIndex(p => limpiar(a.title || '').startsWith(p)); return i < 0 ? 99 : i; };
  return l.filter(a => a.id && a.title).map((a, i) => ({ a, i })).sort((x, y) => r(x.a) - r(y.a) || x.i - y.i).map(x => x.a);
}
const fotos = new Map();
function imagen(b, a, conTexto) {
  const url = a.largeIcon || a.icon;
  const poner = d => { const i = el('img'); i.src = d; i.alt = conTexto ? '' : a.title; if (conTexto) b.prepend(i); else b.replaceChildren(i); };
  if (!/^https?:/.test(url || '')) return;
  if (fotos.has(url)) { const f = fotos.get(url); return f.d ? poner(f.d) : f.w.push(poner); }
  const f = { d: '', w: [poner] }; fotos.set(url, f);
  const id = ++sid;
  iconos.set(id, d => { f.d = d; f.w.forEach(w => w(d)); f.w = []; });
  Android.icon(id, url, tv.ip);
}
function pintarApps() {
  const r = $('#rapidas'), g = $('#apps-lista');
  r.replaceChildren(); g.replaceChildren();
  apps.forEach((a, i) => {
    for (const caja of i < 4 ? [r, g] : [g]) {
      const b = el('button', a.title); b.dataset.app = a.id;
      b.onclick = () => { Android.tick(); lanzar(a); };
      imagen(b, a, caja === g); caja.append(b);
    }
  });
  marcar();
}
function pintarEntradas() {
  const c = $('#entradas'); c.replaceChildren();
  entradas.forEach(d => {
    const b = el('button', d.label || d.id, d.connected ? '' : 'off'); b.dataset.app = d.appId || '';
    b.onclick = () => { Android.tick(); entrada(d); }; c.append(b);
  });
  marcar();
}
const marcar = () => $$('[data-app]').forEach(b => b.classList.toggle('on', !!appActual && b.dataset.app === appActual));

// Botones: responden al tocar, y los que tienen data-r se repiten al dejarlos presionados.
function activar(b, f) {
  let t = 0, tocado = 0;
  const fin = () => { clearTimeout(t); b.classList.remove('pulsado'); };
  b.addEventListener('pointerdown', e => {
    if (e.button) return;
    tocado = Date.now(); b.classList.add('pulsado'); Android.tick(); f();
    if ('r' in b.dataset) { const rep = () => { if (listo) f(); t = setTimeout(rep, 130); }; t = setTimeout(rep, 420); }
  });
  for (const n of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(n, () => { tocado = Date.now(); fin(); });
  b.addEventListener('click', () => { if (Date.now() - tocado > 700) f(); }); // TalkBack y teclado
}
'1234567890'.split('').forEach(n => { const b = el('button', n); b.dataset.b = n; $('#numeros').append(b); });
$$('[data-b]').forEach(b => activar(b, () => boton(b.dataset.b)));
$$('[data-v]').forEach(b => activar(b, () => paso(+b.dataset.v)));
$$('#nav button').forEach(b => b.onclick = () => ir(b.dataset.t));
activar($('#silencio'), () => silenciar(!mudo));
activar($('#borrar'), () => cuando(() => pedir('com.webos.service.ime/deleteCharacters', { count: 1 })));
activar($('#aceptar'), () => cuando(() => pedir('com.webos.service.ime/sendEnterKey')));
$('#encendido').onclick = () => { Android.tick(); encendida() && potencia?.state !== 'Screen Off' ? apagar() : encender(); };
$('#voz').onclick = () => { Android.tick(); Android.listen(); };
$('#estado').onclick = () => ir(vista === 'tv' && tv?.key ? 'control' : 'tv');
$('#escribir').onsubmit = e => { e.preventDefault(); const c = $('#campo'); if (c.value) { escribir(c.value); c.value = ''; } };

/* Puntero */
{
  const pad = $('#tactil'), dedos = new Map();
  let dx = 0, dy = 0, recorrido = 0, inicio = 0, max = 0, pend = false;
  const soltarMov = () => {
    pend = false;
    const x = Math.round(dx), y = Math.round(dy);
    if (!x && !y) return;
    dx -= x; dy -= y;
    if (!listo || !puntero) return;
    Android.send(puntero, max > 1 ? `type:scroll\ndx:0\ndy:${y}\n\n` : `type:move\ndx:${x}\ndy:${y}\ndown:0\n\n`);
  };
  pad.addEventListener('pointerdown', e => {
    pad.setPointerCapture(e.pointerId);
    if (!dedos.size) { recorrido = dx = dy = 0; max = 0; inicio = Date.now(); }
    dedos.set(e.pointerId, [e.clientX, e.clientY]); max = Math.max(max, dedos.size);
  });
  pad.addEventListener('pointermove', e => {
    const a = dedos.get(e.pointerId); if (!a) return;
    const x = e.clientX - a[0], y = e.clientY - a[1];
    dedos.set(e.pointerId, [e.clientX, e.clientY]);
    recorrido += Math.abs(x) + Math.abs(y);
    const k = max > 1 ? .35 : 1.6 + Math.min(2, Math.hypot(x, y) / 12);
    if (max < 2) dx += x * k;
    dy += y * k;
    if (!pend) { pend = true; requestAnimationFrame(soltarMov); }
  });
  const fin = e => {
    if (!dedos.delete(e.pointerId) || dedos.size) return;
    if (e.type === 'pointerup' && max === 1 && recorrido < 10 && Date.now() - inicio < 350) { Android.tick(); crudo('type:click\n\n'); }
  };
  pad.addEventListener('pointerup', fin); pad.addEventListener('pointercancel', fin);
}

/* Elegir TV */
function elegir(ip, uuid) {
  if (!tv || tv.ip !== ip || !tv.key) {
    const igual = tv && uuid && tv.uuid === uuid;
    tv = igual ? { ...tv, ip } : { ip, uuid: uuid || '' };
    if (igual) guardar();
  }
  fallos = 0; conectar();
}
function buscar() { buscandoIp = false; $('#buscar').textContent = 'Buscando…'; $('#buscar').disabled = true; Android.discover(); }
function encontradas(l) {
  if (buscandoIp) {
    buscandoIp = false;
    const n = l.find(x => x.uuid && x.uuid === tv?.uuid);
    if (n && tv && n.ip !== tv.ip && !listo) { tv.ip = n.ip; guardar(); conectar(); }
    return;
  }
  $('#buscar').textContent = 'Buscar otra vez'; $('#buscar').disabled = false;
  const c = $('#lista'); c.replaceChildren();
  l.forEach(x => { const b = el('button', 'TV LG'); b.append(el('small', x.ip + ' · toca para conectar')); b.onclick = () => elegir(x.ip, x.uuid); c.append(b); });
  if (!l.length) c.append(el('p', 'No encontré la TV. Revisa que esté encendida y en el mismo Wi‑Fi, o escribe su IP (la ves en Ajustes > Red de la TV).'));
  else if (l.length === 1 && !tv) elegir(l[0].ip, l[0].uuid);
}
$('#buscar').onclick = buscar;
$('#manual').onsubmit = e => {
  e.preventDefault();
  const v = $('#ip').value.trim();
  if (!/^(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))(\.\d{1,3}){1,3}$/.test(v) || v.split('.').length !== 4) return aviso('Esa IP no parece de tu casa. Ejemplo: 192.168.1.50');
  elegir(v, '');
};
$('#olvidar').onclick = () => {
  soltar(); clearTimeout(reintento); localStorage.removeItem('tv');
  tv = null; apps = []; entradas = []; volumen = null; mudo = false; pintarApps(); pintarEntradas(); pintar(); ir('tv'); buscar();
};

pintar();
if (tv?.key) conectar(); else { tv = null; ir('tv'); buscar(); }
