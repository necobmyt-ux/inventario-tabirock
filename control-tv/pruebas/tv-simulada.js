// TV LG simulada con las reglas del firmware reciente: solo wss, datos del sistema antes de registrar y solicitud sin firma.
const https = require('https'), dgram = require('dgram'), fs = require('fs');
const { WebSocketServer } = require('ws');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
module.exports = function crear({ ip, dir, cert = 'a', uuid = 'tv-prueba' }) {
  const tv = { log: [], botones: [], claves: new Set(), estado: 'Active', vol: 12, mudo: false, aceptar: true, wol: [], texto: '', subs: new Map(), conexiones: new Set() };
  const srv = https.createServer({ key: fs.readFileSync(`${dir}/${cert}.key`), cert: fs.readFileSync(`${dir}/${cert}.crt`) }, (q, r) => r.end(PNG));
  const wss = new WebSocketServer({ server: srv });
  tv.avisar = uri => { for (const [k, f] of tv.subs) if (k.endsWith(uri)) f(); };
  wss.on('connection', (ws, req) => {
    tv.conexiones.add(ws); ws.on('close', () => tv.conexiones.delete(ws)); ws.on('error', () => {});
    if (req.url.startsWith('/puntero')) return ws.on('message', m => tv.botones.push(String(m)));
    let sis = false, reg = false;
    const R = (id, payload, type = 'response', error) => ws.readyState === 1 && ws.send(JSON.stringify({ id, type, payload, error }));
    ws.on('message', d => {
      const m = JSON.parse(d); tv.log.push(m);
      if (m.type === 'hello') return R(m.id, { protocolVersion: 1 }, 'hello');
      if (m.type === 'register') {
        if (!sis || m.payload.manifest.signatures) return R(m.id, {}, 'error', '403 rejected');
        if (tv.claves.has(m.payload['client-key'])) { reg = true; return R(m.id, { 'client-key': m.payload['client-key'] }, 'registered'); }
        R(m.id, { pairingType: 'PROMPT', returnValue: true });
        return setTimeout(() => {
          if (!tv.aceptar) return R(m.id, {}, 'error', '403 User rejected pairing');
          const k = 'clave' + tv.claves.size; tv.claves.add(k); reg = true; R(m.id, { 'client-key': k }, 'registered');
        }, 700);
      }
      const u = m.uri.slice(7), p = m.payload, ok = x => R(m.id, { returnValue: true, ...x });
      if (u === 'system/getSystemInfo') { sis = true; return ok({ modelName: '55NU855BPSA' }); }
      if (!reg) return R(m.id, {}, 'error', '401 insufficient permissions');
      const vivo = f => { f(); if (m.type === 'subscribe') { const k = Math.random() + u; tv.subs.set(k, f); ws.on('close', () => tv.subs.delete(k)); } };
      const vol = () => tv.avisar('audio/getVolume');
      switch (u) {
        case 'com.webos.service.tvpower/power/getPowerState': return vivo(() => ok({ state: tv.estado }));
        case 'audio/getVolume': return vivo(() => ok({ volumeStatus: { volume: tv.vol, muteStatus: tv.mudo } }));
        case 'audio/volumeUp': tv.vol++; ok(); return vol();
        case 'audio/volumeDown': tv.vol--; ok(); return vol();
        case 'audio/setVolume': tv.vol = p.volume; ok(); return vol();
        case 'audio/setMute': tv.mudo = p.mute; ok(); return vol();
        case 'com.webos.applicationManager/getForegroundAppInfo': return vivo(() => ok({ appId: 'netflix' }));
        case 'com.webos.applicationManager/listLaunchPoints': return ok({ launchPoints: [['browser', 'Navegador web'], ['amazon', 'Prime Video'], ['youtube.leanback.v4', 'YouTube'], ['netflix', 'Netflix'], ['disney', 'Disney+'], ['pp', 'Paramount+'], ['tienda', 'Apps <b>x</b>']].map(([id, title]) => ({ id, title, icon: `https://${ip}:3001/i.png` })) });
        case 'tv/getExternalInputList': return ok({ devices: [1, 2, 3].map(n => ({ id: 'HDMI_' + n, label: n === 1 ? 'Xbox' : 'HDMI ' + n, connected: n === 1, appId: 'com.webos.app.hdmi' + n })) });
        case 'com.webos.service.connectionmanager/getinfo': return ok({ wifiInfo: { macAddress: 'aa:bb:cc:00:11:22' } });
        case 'com.webos.service.networkinput/getPointerInputSocket': return ok({ socketPath: `wss://${ip}:3001/puntero/x.sock` });
        case 'com.webos.service.ime/insertText': tv.texto += p.text; return ok();
        case 'system/turnOff': ok(); return setTimeout(tv.apagar, 50);
        default: return ok();
      }
    });
  });
  tv.apagar = () => { tv.estado = 'Off'; for (const c of tv.conexiones) c.terminate(); srv.close(); srv.closeAllConnections(); };
  tv.prender = () => new Promise(r => { tv.estado = 'Active'; srv.listen(3001, ip, r); });
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', (m, r) => {
    if (String(m).includes('M-SEARCH') && tv.estado === 'Active') udp.send(`HTTP/1.1 200 OK\r\nST: urn:lge-com:service:webos-second-screen:1\r\nUSN: uuid:${uuid}::urn:x\r\n\r\n`, r.port, r.address);
  });
  udp.bind(1900, () => { try { udp.addMembership('239.255.255.250', ip); } catch (e) { console.log('sin multicast', e.message); } });
  const w = dgram.createSocket('udp4');
  w.on('message', m => { tv.wol.push(m.toString('hex')); if (tv.estado === 'Off') { tv.estado = 'Prendiendo'; setTimeout(tv.prender, 1500); } });
  w.bind(9);
  tv.cerrar = () => { tv.apagar(); udp.close(); w.close(); };
  return tv;
};
