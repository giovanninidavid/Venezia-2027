'use strict';
const $ = (s, r = document) => r.querySelector(s);
const es = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const mem = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
const main = $('#main'), nav = $('#nav'), dlg = $('#dlg');
let codice = decodeURIComponent(location.hash.slice(1)) || mem.get('codice') || '';
let C = mem.get('contenuti'), S = mem.get('stato'), io = mem.get('io'), geo = null, coda = [];
let vista = 'giorni', giorno = null, mappa = 'a', gps = null;
const ROMA = 'Europe/Rome';
const oraDi = t => new Date(t).toLocaleTimeString('it-IT', { timeZone: ROMA, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const giornoDi = t => new Date(t).toLocaleDateString('sv-SE', { timeZone: ROMA });
const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128; const h = [...b].map(x => x.toString(16).padStart(2, '0')).join(''); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };

function avviso(t) { const a = $('#avviso'); a.textContent = t; a.classList.add('su'); clearTimeout(avviso.t); avviso.t = setTimeout(() => a.classList.remove('su'), 3800); }
async function api(p, o = {}) {
  const r = await fetch('/api/' + p, { ...o, headers: { 'x-codice': encodeURIComponent(o.codice || codice) } });
  if (!r.ok) { const e = new Error((await r.json().catch(() => ({}))).errore || 'Errore'); e.stato = r.status; throw e; }
  return r;
}

/* Foto in attesa: restano nel telefono finche' non arrivano al server */
const db = () => new Promise((ok, no) => { const r = indexedDB.open('venezia', 1); r.onupgradeneeded = () => r.result.createObjectStore('coda', { keyPath: 'id' }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const op = async (modo, f) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction('coda', modo), r = f(t.objectStore('coda')); t.oncomplete = () => { d.close(); ok(r.result); }; t.onerror = () => no(t.error); }); };
let inInvio = false;
async function svuota() {
  if (inInvio) return; inInvio = true;
  try {
    for (const f of await op('readonly', s => s.getAll())) {
      if (f.aspetta > Date.now()) continue;
      if (f.album) {
        const q = new URLSearchParams({ id: f.id, ts: f.quando, mini: f.mini });
        try { await api('album?' + q, { method: 'POST', body: f.dati, codice: f.codice }); }
        catch (e) { if (!e.stato || e.stato >= 500 || e.stato === 401) break; continue; } // rifiutata: resta in attesa, non si butta
        await op('readwrite', s => s.delete(f.id));
        continue;
      }
      const q = new URLSearchParams({ id: f.id, tipo: f.tipo, squadra: f.squadra, eta: Date.now() - f.quando });
      if (f.pos) for (const k in f.pos) q.set(k, f.pos[k]);
      try { await api('foto?' + q, { method: 'POST', body: f.dati, codice: f.codice }); }
      catch (e) { if (!e.stato || e.stato >= 500 || e.stato === 401) break; continue; } // rifiutata: resta in attesa, non si butta
      await op('readwrite', s => s.delete(f.id));
    }
  } catch { /* si riprova al prossimo giro */ }
  finally { inInvio = false; }
  coda = await op('readonly', s => s.getAll()).catch(() => []);
}
async function rimpicciolisci(file, lato = 1280, qual = .8) {
  const u = URL.createObjectURL(file);
  try {
    const i = new Image(); i.src = u; await i.decode();
    const k = Math.min(1, lato / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas');
    c.width = i.naturalWidth * k; c.height = i.naturalHeight * k; c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', qual)); if (!b) throw 0; return b.arrayBuffer();
  } finally { URL.revokeObjectURL(u); }
}
// Posizione al momento della foto; se non arriva in fretta la foto parte senza.
const posizione = () => Promise.race([
  new Promise(ok => navigator.geolocation ? navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude.toFixed(5), lon: p.coords.longitude.toFixed(5), prec: Math.round(p.coords.accuracy) }), () => ok(null), { enableHighAccuracy: true, maximumAge: 20000, timeout: 8000 }) : ok(null)),
  new Promise(ok => setTimeout(ok, 9000, null)),
]);
async function invia(file, tipo, squadra) {
  const quando = Date.now();
  avviso('Carico la foto…');
  const dove = posizione();
  let dati; try { dati = await rimpicciolisci(file); } catch { return avviso('Non riesco a leggere questa foto. Riprova.'); }
  // Prima si salva la foto, poi si aggiunge la posizione: se l'app si chiude non si perde nulla.
  const f = { id: uuid(), tipo, squadra, codice, quando, dati };
  await op('readwrite', s => s.put({ ...f, aspetta: Date.now() + 12000 }));
  const pos = await dove;
  await op('readwrite', s => s.put({ ...f, pos }));
  await svuota(); await aggiorna(); disegna();
  avviso(coda.some(x => x.id === f.id) ? 'La foto non è ancora partita: l’app riprova da sola. L’ora è già salvata.' : 'Foto caricata!');
}
async function aggiorna() {
  try { S = await (await api('stato')).json(); mem.set('stato', S); return true; }
  catch (e) { if (e.stato === 401) entra('Il codice non è più valido.'); return false; }
}

/* Ingresso */
function entra(msg) {
  nav.hidden = true;
  main.innerHTML = `<img class="grande" src="/img/cover.jpg" alt=""><p class="marca">Giovannini Travel</p><h1>Venezia</h1><p>${es(msg || 'Apri il tuo link personale, oppure scrivi qui il tuo codice.')}</p><form><label>Codice<input class="campo" name="c" autocapitalize="characters" autocomplete="off" required></label><button class="b largo">Entra</button></form>${GES}`;
  $('form').onsubmit = e => { e.preventDefault(); codice = e.target.c.value.trim().toUpperCase(); avvia(true); };
}
// Le vedette vedono la loro squadra ma non fotografano.
const gioca = () => io.squadra && !io.vedetta;
function benvenuto() {
  if (!io.saluto || mem.get('visto') === io.nome) return mostra();
  const v = io.saluto; nav.hidden = true; scrollTo(0, 0);
  main.innerHTML = `<div class="festa ${io.squadra || ''}"><img src="/img/icona.png" alt="" width="132" height="132"><h1>${es(v.titolo)}</h1><p class="grado">${es(v.grado)}</p><p>${es(v.testo)}</p></div>${io.squadra ? `${C.regole}` : ''}<button class="b oro largo" id="via">${gioca() ? 'Inizia il gioco' : io.vedetta ? 'Guarda la squadra' : 'Entra'}</button>`;
  $('#via').onclick = () => { if (gioca()) posizione(); mem.set('visto', io.nome); vista = io.squadra ? 'leoni' : 'giorni'; scrollTo(0, 0); mostra(); };
}
async function avvia(nuovo) {
  if (!codice) return entra();
  try { C = await (await api('contenuti')).json(); mem.set('contenuti', C); mem.set('codice', codice); }
  catch (e) { if (e.stato === 403) return entra('L’album non è ancora aperto. Riprova più avanti.'); if (e.stato === 401) return entra(nuovo ? 'Codice sbagliato, riprova.' : 'Questo link non vale più: serve quello nuovo.'); if (!C || nuovo) return entra('Non c’è rete. Riprova tra poco.'); }
  if (C.ospite) { nav.hidden = true; return vAlbum(); }
  io = C.persone[0]; mem.set('io', io); await aggiorna(); benvenuto(); svuota().then(ridisegnaGioco);
}

/* Navigazione */
const ICONE = { giorni: ['Programma', '<rect x="3" y="5" width="18" height="16"/><path d="M3 10h18M8 2v5M16 2v5"/>'], mappe: ['Mappe', '<path d="M9 4 3 6v15l6-2 6 2 6-2V4l-6 2zM9 4v15M15 6v15"/>'], leoni: ['Leoni', '<path d="M12 7C9 4 5 4 2 5v14c3-1 7-1 10 2 3-3 7-3 10-2V5c-3-1-7-1-10 2zM12 7v14"/>'], album: ['Album', '<rect x="3" y="4" width="18" height="16"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="m3 18 6-5 4 3 4-5 4 4"/>'], cibo: ['Mangiare', '<path d="M6 2v8M3 2v5a3 3 0 0 0 6 0V2M6 10v12M18 22V2c-3 1-4 5-4 11h4"/>'], info: ['Venezia', '<circle cx="12" cy="12" r="10"/><path d="M12 11v6M12 7v.5"/>'] };
function mostra() {
  nav.hidden = false;
  nav.innerHTML = '<div>' + Object.entries(ICONE).map(([k, [t, d]]) => `<button data-v="${k}" ${k === vista ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>${t}</button>`).join('') + '</div>';
  nav.querySelectorAll('button').forEach(b => b.onclick = () => { vista = b.dataset.v; scrollTo(0, 0); mostra(); if (vista === 'leoni') aggiorna().then(ridisegnaGioco); });
  if (vista !== 'mappe') fermaGps();
  disegna();
}
const disegna = () => ({ giorni: vGiorni, mappe: vMappe, leoni: vLeoni, album: vAlbum, cibo: vCibo, info: vInfo })[vista]();
const ridisegnaGioco = () => { if (vista === 'leoni' && !nav.hidden && !dlg.open) vLeoni(); };
const seg = (voci, att) => `<div class="seg">${voci.map(([k, t]) => `<button data-s="${k}" aria-pressed="${k === att}">${t}</button>`).join('')}</div>`;
const suSeg = f => main.querySelectorAll('[data-s]').forEach(b => b.onclick = () => f(b.dataset.s));
const GES = '<div class="ges"><img src="/img/logo-ges.svg" alt="Giovannini Engineering Software" width="207" height="60"></div>';
const strada = p => `https://www.google.com/maps/dir/?api=1&destination=${p[0]},${p[1]}&travelmode=walking`;

// Solo l'arbitro riceve dal server i posti dei leoni.
const segreti = r => C.segreto?.righe[`${giorno} ${r.ora}`] || [];
const leoneSegreto = id => { const s = C.segreto.dove[id]; return `<div class="segreto"><b class="num l">${id}</b><div><b>${es(C.leoni.find(l => l.id === id).tit)}</b><p>${es(s.testo)}</p><a href="${strada(s.p)}" target="_blank" rel="noopener">Portami qui</a></div></div>`; };
function vGiorni() {
  const oggi = giornoDi(Date.now()), G = C.giorni;
  if (!G.some(g => g.id === giorno)) giorno = (G.find(g => g.data === oggi) || G[0]).id;
  const g = G.find(x => x.id === giorno), min = t => { const [h, m] = t.split(':'); return h * 60 + +m; };
  const adesso = min(new Date().toLocaleTimeString('it-IT', { timeZone: ROMA, hour: '2-digit', minute: '2-digit' }));
  const ora = g.data === oggi ? g.righe.findLastIndex(r => min(r.ora) <= adesso) : -1;
  const manca = Math.round((new Date(G[0].data) - new Date(oggi)) / 864e5);
  main.innerHTML = `<img class="grande" src="/img/${g.foto}.jpg" alt=""><h1>${es(g.titolo)}</h1>${manca > 0 ? `<p>${manca === 1 ? 'Si parte domani!' : `Mancano ${manca} giorni alla partenza.`}</p>` : ''}${seg(G.map(x => [x.id, x.nome]), giorno)}
  ${g.righe.map((r, i) => `<div class="riga ${segreti(r).length ? 'leone' : ''} ${i === ora ? 'adesso' : ''}"><time>${r.ora.replace(/^0/, '')}</time><div>${i === ora ? '<span class="ora">Adesso</span>' : ''}<h3>${es(r.cosa)}</h3>${r.testo ? `<p>${es(r.testo)}</p>` : ''}${r.sfida ? `<div class="sfida"><b>${es(r.sfida.titolo)}</b><p>${es(r.sfida.testo)}</p><details><summary>Scopri chi era</summary><p>${es(r.sfida.risposta)}</p></details></div>` : ''}${segreti(r).map(leoneSegreto).join('')}</div></div>`).join('')}
  ${g.nota ? `<p class="nota">${es(g.nota)}</p>` : ''}<div class="tasti"><button class="b" id="vm">Apri la mappa</button></div>`;
  suSeg(k => { giorno = k; vGiorni(); });
  $('#vm').onclick = () => { mappa = g.mappa; vista = 'mappe'; scrollTo(0, 0); mostra(); };
}

async function vMappe() {
  geo ||= await fetch('/mappe/geo.json').then(r => r.json()).catch(() => null);
  if (vista !== 'mappe') return;
  const m = C.mappe.find(x => x.id === mappa) || C.mappe[0], g = geo?.[m.id];
  const G = [...new Set(C.mappe.map(x => x.giorno))], sorelle = C.mappe.filter(x => x.giorno === m.giorno);
  main.innerHTML = `<h1>${es(m.titolo)}</h1>${seg(G.map(x => [x, x]), m.giorno)}${sorelle.length > 1 ? seg(sorelle.map(x => [x.id, x.breve]), m.id) : ''}
  <div class="mappa" style="aspect-ratio:1000/${g?.h || 970}"><div><img src="/mappe/${m.id}.svg" alt="Mappa: ${es(m.titolo)}">${perni(m.id, g)}<i class="io" hidden></i></div></div>${perni(m.id, g) ? '<p class="solo">I leoni in giallo li vedi solo tu.</p>' : ''}
  <div class="tasti"><button class="b oro" id="gps">${gps ? 'Nascondi posizione' : 'Dove sono?'}</button><button class="b vuoto" id="tutta">Mappa intera</button></div>
  ${m.nota ? `<p>${es(m.nota)}</p>` : ''}<ol class="tappe">${m.tappe.map((t, i) => `<li><b class="num ${t.leone ? 'l' : ''}">${i + 1}</b><span>${es(t.nome)}</span><a href="${strada(t.p)}" target="_blank" rel="noopener">Portami qui</a></li>`).join('')}</ol>`;
  suSeg(k => { mappa = C.mappe.find(x => x.id === k || x.giorno === k).id; vMappe(); });
  const reset = zoom($('.mappa')); $('#tutta').onclick = reset;
  $('#gps').onclick = () => { if (gps) { fermaGps(); vMappe(); } else avviaGps(); };
  segna();
}
const perni = (m, g) => g && C.segreto ? Object.entries(C.segreto.dove).filter(([, s]) => s.mappa === m).map(([id, s]) => `<b class="perno" style="left:${(s.p[1] - g.lo0) * g.sx / 10}%;top:${(g.la1 - s.p[0]) * g.sy / g.h * 100}%">${id}</b>`).join('') : '';
function zoom(el) {
  const d = el.firstElementChild, P = new Map(); let k = 1, x = 0, y = 0, prima = null;
  const metti = () => { const w = el.clientWidth, h = el.clientHeight; k = Math.min(6, Math.max(1, k)); x = Math.min(0, Math.max(w - w * k, x)); y = Math.min(0, Math.max(h - h * k, y)); d.style.transform = `translate(${x}px,${y}px) scale(${k})`; el.style.touchAction = k > 1 ? 'none' : 'pan-y'; el.querySelectorAll('.io,.perno').forEach(i => i.style.transform = `scale(${1 / k})`); };
  const attorno = (f, cx, cy) => { const n = Math.min(6, Math.max(1, k * f)); x = cx - (cx - x) * n / k; y = cy - (cy - y) * n / k; k = n; metti(); };
  const punto = () => { const r = el.getBoundingClientRect(), a = [...P.values()], cx = a.reduce((s, p) => s + p[0], 0) / a.length - r.left, cy = a.reduce((s, p) => s + p[1], 0) / a.length - r.top; return { cx, cy, dist: a.length > 1 ? Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]) : 0 }; };
  el.onpointerdown = e => { P.set(e.pointerId, [e.clientX, e.clientY]); prima = punto(); };
  el.onpointermove = e => { if (!P.has(e.pointerId)) return; if (k > 1 || P.size > 1) try { el.setPointerCapture(e.pointerId); } catch { /* dito gia' alzato */ } P.set(e.pointerId, [e.clientX, e.clientY]); const n = punto(); if (prima.dist && n.dist) attorno(n.dist / prima.dist, n.cx, n.cy); if (k > 1) { x += n.cx - prima.cx; y += n.cy - prima.cy; } metti(); prima = n; };
  el.onpointerup = el.onpointercancel = e => { P.delete(e.pointerId); if (P.size) prima = punto(); };
  el.addEventListener('touchmove', e => { if (e.touches.length > 1 || k > 1) e.preventDefault(); }, { passive: false });
  el.ondblclick = e => { const r = el.getBoundingClientRect(); attorno(k > 3 ? .01 : 2, e.clientX - r.left, e.clientY - r.top); };
  el.onwheel = e => { e.preventDefault(); const r = el.getBoundingClientRect(); attorno(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top); };
  metti(); return () => { k = 1; metti(); };
}
function avviaGps() {
  if (!navigator.geolocation) return avviso('Questo telefono non dà la posizione.');
  avviso('Cerco la posizione…'); let detto = false;
  gps = { id: navigator.geolocation.watchPosition(p => { gps.p = [p.coords.latitude, p.coords.longitude]; const dentro = segna(); if (!detto) { detto = true; if (!dentro) avviso('Sei fuori da questa mappa.'); } }, e => { fermaGps(); avviso(e.code === 1 ? 'Posizione bloccata: attivala nelle impostazioni del telefono.' : 'Posizione non trovata, riprova all’aperto.'); if (vista === 'mappe') vMappe(); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }) };
  $('#gps').textContent = 'Nascondi posizione';
}
function fermaGps() { if (gps) navigator.geolocation.clearWatch(gps.id); gps = null; }
function segna() {
  const i = $('.io'), g = geo?.[mappa]; if (!i || !g || !gps?.p) return false;
  const X = (gps.p[1] - g.lo0) * g.sx / 10, Y = (g.la1 - gps.p[0]) * g.sy / g.h * 100, ok = X >= 0 && X <= 100 && Y >= 0 && Y <= 100;
  i.hidden = !ok; i.style.left = X + '%'; i.style.top = Y + '%'; return ok;
}

function vCibo() {
  main.innerHTML = `<h1>Mangiare</h1>
  ${C.posti.map(p => `<div class="posto"><span class="ora">${es(p.quando)}</span><h3>${es(p.nome)}</h3><p>${es(p.dove)}</p>${p.nota ? `<p>${es(p.nota)}</p>` : ''}<div class="tasti">${p.tel ? `<a class="b vuoto" href="tel:${p.tel.replace(/\s/g, '')}">Chiama</a>` : ''}<a class="b vuoto" href="${strada(p.p)}" target="_blank" rel="noopener">Portami qui</a></div></div>`).join('')}`;
}
function vInfo() {
  main.innerHTML = `<img class="grande" src="/img/rialto.jpg" alt=""><p class="marca">Giovannini Travel</p><h1>Venezia</h1>${C.info.map((x, i) => `<details ${i ? '' : 'open'}><summary>${es(x.titolo)}</summary>${x.html}</details>`).join('')}<p style="margin-top:20px">Su questo dispositivo: <b>${es(io.nome)}</b></p>${io.saluto ? '<button class="b vuoto" id="cambia">Rivedi il benvenuto</button>' : ''}${GES}`;
  if ($('#cambia')) $('#cambia').onclick = () => { mem.set('visto', null); benvenuto(); };
}

/* Gioco */
function apri() { dlg.querySelectorAll('[data-x]').forEach(b => b.onclick = () => dlg.close()); dlg.showModal(); }
dlg.onclose = () => ridisegnaGioco();
const urlFoto = new Map();
async function metti(img) {
  const id = img.dataset.f;
  try { if (!urlFoto.has(id)) urlFoto.set(id, api('foto/' + id).then(r => r.blob()).then(URL.createObjectURL)); img.src = await urlFoto.get(id); }
  catch { urlFoto.delete(id); }
}
const TIPI = { senza: 'Senza libro', aperto: 'Libro aperto', chiuso: 'Libro chiuso' };
const LIBRI = {
  senza: '<path d="M12 7C9 4 5 4 2 5v14c3-1 7-1 10 2 3-3 7-3 10-2V5c-3-1-7-1-10 2z" opacity=".35"/><path d="M4 21 20 3"/>',
  aperto: '<path d="M12 7C9 4 5 4 2 5v14c3-1 7-1 10 2 3-3 7-3 10-2V5c-3-1-7-1-10 2zM12 7v14"/>',
  chiuso: '<path d="M6 3h13v14H6a2 2 0 0 0 0 4h13M6 3a2 2 0 0 0-2 2v14"/><path d="M11.5 7v6M9 9.5h5"/>',
};
const libro = t => `<svg viewBox="0 0 24 24" aria-hidden="true">${LIBRI[t] || ''}</svg>`;
let perChi = 'maschi';
// Solo per l'arbitro: distanze in metri, il leone conosciuto piu' vicino, le foto che forse sono dello stesso leone.
const metri = (a, b) => Math.hypot((a[0] - b[0]) * 111200, (a[1] - b[1]) * 78000);
const punto = f => f.lat == null ? null : [f.lat, f.lon];
function dovEra(f) {
  if (!io.arbitro) return '';
  if (!punto(f)) return '<br><small>Posizione non arrivata</small>';
  const [id, m] = Object.entries(C.segreto?.dove || {}).map(([id, s]) => [id, metri(punto(f), s.p)]).sort((a, b) => a[1] - b[1])[0] || [];
  return `<br><small>${m < 150 ? `Vicino a: ${es(C.leoni.find(l => l.id === id).tit)}` : 'Lontano dai leoni che conosci'}</small>`;
}
const buone = l => S.foto.filter(f => f.ok && f.leone === l.id);
const coppia = (a, b) => [a.id, b.id].sort().join();
function forseUguali(l) {
  const no = mem.get('diversi') || [];
  return S.leoni.filter(x => x.tipo !== 'tesoro' && x.id > l.id && !no.includes(coppia(l, x)) && buone(l).some(a => buone(x).some(b => punto(a) && punto(b) && metri(punto(a), punto(b)) < 60)));
}
function carta(l, n) {
  const foto = buone(l), mia = io.squadra && foto.some(f => f.squadra === io.squadra), vede = io.arbitro || mia || !io.squadra;
  return `<div class="leo"><b class="num l">${n}</b><div><h3 class="tipo">${libro(l.tipo)}${TIPI[l.tipo] || ''}</h3>
  ${foto.map(f => { const v = S.voci.find(x => x.foto === f.id); return `<div class="esito">${vede ? `<button data-apri="${f.id}" aria-label="Apri la foto"><img data-f="${f.id}" alt=""></button>` : '<span class="noimg"></span>'}<span>${es(f.chi)}, ${oraDi(f.ts)}${f.tardi ? ' (senza rete)' : ''}${dovEra(f)}</span><span class="pt ${f.squadra}">+${v ? v.punti : 0}</span></div>`; }).join('')}
  ${io.arbitro ? `<div class="seg tre">${Object.entries(TIPI).map(([k, t]) => `<button data-t="${k}" data-l="${l.id}" aria-pressed="${k === l.tipo}">${t}</button>`).join('')}</div>${forseUguali(l).map(x => `<button class="b oro largo" data-u="${l.id},${x.id}">Forse è lo stesso del numero ${numero(x.id)}</button>`).join('')}` : ''}</div></div>`;
}
const visibili = () => S.leoni.filter(l => l.tipo !== 'tesoro' && buone(l).length);
const numero = id => visibili().findIndex(l => l.id === id) + 1;
function vedetta() {
  const v = [...new Set(S.voci.filter(v => v.squadra === io.squadra).map(v => v.leone))], t = v.filter(x => x.startsWith('t-')).length, n = v.length - t;
  return `<p class="nota">La tua squadra ha trovato <b>${n === 1 ? '1 leone' : n + ' leoni'}</b> e <b>${t === 1 ? '1 tesoro' : t + ' tesori'}</b>. Aggiornato alle ${oraDi(S.ora).slice(0, 5)}.</p>`;
}
// Tesori: cose da trovare nei luoghi del viaggio, 3 punti a ogni squadra che le fotografa.
const aperti = new Set();
function tesori(sq) {
  if (!C.tesori?.length) return '';
  const scatta = gioca() || io.arbitro;
  return `<h2>I tesori da trovare</h2><p>Non sono leoni. Ognuno vale <b>3 punti</b> per ogni squadra che lo fotografa.</p>${[...new Set(C.tesori.map(t => t.luogo))].map(g => {
    const qui = C.tesori.filter(t => t.luogo === g), prese = qui.filter(t => buone({ id: 't-' + t.id }).some(f => f.squadra === sq)).length;
    return `<details data-g="${es(g)}" ${aperti.has(g) ? 'open' : ''}><summary>${es(g)}${sq ? ` <small class="quanti">${prese} su ${qui.length}</small>` : ''}</summary>${qui.map(t => {
      const id = 't-' + t.id, foto = S.voci.filter(v => v.leone === id).map(v => S.foto.find(f => f.id === v.foto)), mia = foto.some(f => f.squadra === sq), vede = io.arbitro || !io.squadra || mia;
      return `<div class="tes"><h3 class="tipo">${es(t.tit)}</h3><p>${es(t.testo)}</p>${foto.map(f => `<div class="esito">${vede ? `<button data-apri="${f.id}" aria-label="Apri la foto"><img data-f="${f.id}" alt=""></button>` : '<span class="noimg"></span>'}<span>${es(f.chi)}, ${oraDi(f.ts)}${f.tardi ? ' (senza rete)' : ''}</span><span class="pt ${f.squadra}">+3</span></div>`).join('')}${scatta && !mia ? coda.some(f => f.tipo === id && f.squadra === sq) ? '<p class="nota">Foto in attesa della rete.</p>' : `<label class="b foto ${sq}">Fotografa<input type="file" accept="image/*" capture="environment" data-tipo="${id}" aria-label="Fotografa: ${es(t.tit)}"></label>` : ''}</div>`;
    }).join('')}</details>`;
  }).join('')}`;
}
function vLeoni() {
  if (!S) { main.innerHTML = '<h1>I leoni</h1><p>Serve la rete per aprire il gioco la prima volta.</p>'; return; }
  const attesa = coda.filter(f => !f.album).length, oggi = giornoDi(Date.now()), diOggi = q => S.voci.filter(v => v.squadra === q && giornoDi(v.ts) === oggi).reduce((s, v) => s + v.punti, 0);
  const { maschi: m, femmine: f } = S.punti, sq = io.arbitro ? perChi : io.squadra, lista = visibili();
  main.innerHTML = `<h1>Leoni e tesori</h1><div class="sq"><div class="maschi">Maschi<b>${m}</b><small>oggi +${diOggi('maschi')}</small></div><div class="femmine">Femmine<b>${f}</b><small>oggi +${diOggi('femmine')}</small></div></div>
  <p><b>${m === f ? m ? 'Parità!' : 'Il gioco è aperto.' : (m > f ? 'Maschi' : 'Femmine') + ' in testa.'}</b></p>${io.vedetta ? vedetta() : ''}
  ${attesa ? `<div class="attesa">${attesa === 1 ? '1 foto in attesa' : attesa + ' foto in attesa'}: partono da sole appena possibile. <button class="b" id="ri">Riprova ora</button></div>` : ''}
  ${gioca() || io.arbitro ? `<h2>${io.arbitro ? 'Aggiungi una foto' : 'Hai trovato un leone?'}</h2>${io.arbitro ? seg([['maschi', 'Per i maschi'], ['femmine', 'Per le femmine']], perChi) : '<p>Guarda bene il libro, tocca quello giusto e fotografa.</p>'}
  <div class="scelte">${Object.entries(TIPI).map(([k, t]) => `<label class="b foto ${sq}">${libro(k)}<span>${t}</span><small>${k === 'chiuso' ? '4 punti' : '2 punti'}</small><input type="file" accept="image/*" capture="environment" data-tipo="${k}"></label>`).join('')}</div>` : ''}
  ${tesori(sq)}
  <details><summary>Regole</summary>${C.regole}</details>
  <h2>Leoni trovati</h2>${lista.map((l, i) => carta(l, i + 1)).reverse().join('') || '<p>Ancora nessuno.</p>'}
  ${io.arbitro ? `<details><summary>I leoni che conosci</summary><p>Questa lista la vedi solo tu.</p>${C.leoni.map(l => `<p><b>${es(l.id)}. ${es(l.tit)}</b><br>${es(l.soluzione)}</p>`).join('')}</details><h2>Arbitro</h2><p>Toccando una foto puoi annullarla o dire che è lo stesso leone di un’altra. Prima di partire azzera le prove.</p><button class="b vuoto largo" id="annullate">Foto annullate</button><button class="b vuoto largo" id="zero">Azzera la partita</button>` : ''}`;
  main.querySelectorAll('[data-f]').forEach(metti);
  suSeg(k => { perChi = k; vLeoni(); });
  main.querySelectorAll('[data-tipo]').forEach(i => i.onchange = () => i.files[0] && invia(i.files[0], i.dataset.tipo, sq));
  main.querySelectorAll('[data-g]').forEach(d => d.ontoggle = () => aperti[d.open ? 'add' : 'delete'](d.dataset.g));
  main.querySelectorAll('[data-apri]').forEach(b => b.onclick = () => apriFoto(b.dataset.apri));
  main.querySelectorAll('[data-t]').forEach(b => b.onclick = () => comando({ azione: 'tipo', id: b.dataset.l, valore: b.dataset.t }));
  main.querySelectorAll('[data-u]').forEach(b => b.onclick = () => confronta(...b.dataset.u.split(',')));
  if ($('#ri')) $('#ri').onclick = async () => { await svuota(); await aggiorna(); vLeoni(); if (coda.length) avviso('Ancora niente rete.'); };
  if ($('#zero')) $('#zero').onclick = () => { dlg.className = ''; dlg.innerHTML = '<h2>Azzerare la partita?</h2><p>Si cancellano per sempre tutte le foto e tutti i punti.</p><button class="b largo femmine" id="si">Cancella tutto</button><button class="b vuoto largo" data-x>Annulla</button>'; $('#si').onclick = async () => { await comando({ azione: 'azzera' }); dlg.close(); }; apri(); };
  if ($('#annullate')) $('#annullate').onclick = () => { const a = S.foto.filter(x => !x.ok); dlg.className = ''; dlg.innerHTML = `<h2>Foto annullate</h2>${a.map(x => `<p>${es(x.chi)}, ${oraDi(x.ts)} <button class="b vuoto" data-r="${x.id}">Ripristina</button></p>`).join('') || '<p>Nessuna.</p>'}<button class="b largo" data-x>Chiudi</button>`; dlg.querySelectorAll('[data-r]').forEach(b => b.onclick = async () => { await comando({ azione: 'valida', id: b.dataset.r, valore: true }); dlg.close(); }); apri(); };
}
// Due leoni a confronto: se sono lo stesso, il piu' vecchio resta e l'altro si unisce.
function confronta(a, b) {
  const [la, lb] = [a, b].map(id => S.leoni.find(l => l.id === id)).sort((x, y) => buone(x)[0].ts - buone(y)[0].ts);
  dlg.className = '';
  dlg.innerHTML = `<h2>È lo stesso leone?</h2><div class="due">${[la, lb].map(l => { const f = buone(l)[0]; return `<div><img data-f="${f.id}" alt=""><p><b>Numero ${numero(l.id)}</b><br>${es(f.chi)}, ${oraDi(f.ts)}<br>${TIPI[l.tipo]}</p></div>`; }).join('')}</div><button class="b oro largo" id="si">Sì, è lo stesso</button><button class="b vuoto largo" id="no">No, sono due leoni</button><button class="b largo" data-x>Chiudi</button>`;
  dlg.querySelectorAll('[data-f]').forEach(metti);
  $('#si').onclick = async () => { await comando({ azione: 'unisci', id: lb.id, valore: la.id }); dlg.close(); };
  $('#no').onclick = () => { mem.set('diversi', [...(mem.get('diversi') || []), coppia(la, lb)]); dlg.close(); };
  if (dlg.open) dlg.querySelectorAll('[data-x]').forEach(x => x.onclick = () => dlg.close()); else apri();
}
async function comando(o) { try { await api('arbitro', { method: 'POST', body: JSON.stringify(o) }); await aggiorna(); ridisegnaGioco(); } catch { avviso('Non riuscito: controlla la rete.'); ridisegnaGioco(); } }
function apriFoto(id) {
  const f = S.foto.find(x => x.id === id), tes = f.leone.startsWith('t-'), altri = io.arbitro && !tes ? visibili().filter(l => l.id !== f.leone) : []; dlg.className = '';
  dlg.innerHTML = `<img alt="Foto di ${es(f.chi)}"><p><b>${es(f.chi)}</b>, ${new Date(f.ts).toLocaleDateString('it-IT', { timeZone: ROMA })} alle ${oraDi(f.ts)}</p>${io.arbitro && f.lat != null ? `<a class="b vuoto largo" href="https://www.google.com/maps/search/?api=1&query=${f.lat},${f.lon}" target="_blank" rel="noopener">Dove è stata scattata</a>` : ''}${io.arbitro ? `${altri.length ? `<h2>È lo stesso leone di…</h2><div class="griglia">${altri.map(l => `<button data-c="${l.id}" aria-label="Numero ${numero(l.id)}"><img data-f="${buone(l)[0].id}" alt=""></button>`).join('')}</div>` : ''}${!tes && buone({ id: f.leone }).length > 1 ? '<button class="b vuoto largo" id="sep">È un altro leone: separa</button>' : ''}<button class="b femmine largo" id="no">Annulla questa foto</button>` : ''}<button class="b largo" data-x>Chiudi</button>`;
  const i = $('img', dlg); i.dataset.f = id; metti(i);
  dlg.querySelectorAll('.griglia [data-f]').forEach(metti);
  dlg.querySelectorAll('[data-c]').forEach(b => b.onclick = () => confronta(f.leone, b.dataset.c));
  if ($('#sep')) $('#sep').onclick = async () => { await comando({ azione: 'separa', id }); dlg.close(); };
  if ($('#no')) $('#no').onclick = async () => { await comando({ azione: 'valida', id, valore: false }); dlg.close(); };
  apri();
}
/* Album di famiglia */
let A = mem.get('album');
async function leggiAlbum() { try { A = await (await api('album')).json(); mem.set('album', A); return true; } catch { return false; } }
// Data dello scatto scritta dentro la foto (EXIF), se c'e'.
async function dataScatto(file) {
  try {
    const v = new DataView(await file.slice(0, 131072).arrayBuffer());
    for (let i = 2; v.getUint8(i) === 0xff; i += 2 + v.getUint16(i + 2)) {
      if (v.getUint8(i + 1) !== 0xe1 || v.getUint32(i + 4) !== 0x45786966) continue;
      const t = i + 10, le = v.getUint16(t) === 0x4949, u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
      const cerca = (d, tag) => { for (let k = 0; k < u16(d); k++) if (u16(d + 2 + k * 12) === tag) return u32(d + 10 + k * 12); };
      const ifd = u32(4), sub = cerca(ifd, 0x8769), o = (sub && cerca(sub, 0x9003)) || cerca(ifd, 0x132);
      const m = o && String.fromCharCode(...new Uint8Array(v.buffer, t + o, 19)).match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
      if (m) return +new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      break;
    }
  } catch { /* nessuna data */ }
  return file.lastModified || Date.now();
}
async function inAlbum(files) {
  let rotte = 0;
  for (const [i, file] of files.entries()) {
    avviso(files.length > 1 ? `Preparo la foto ${i + 1} di ${files.length}…` : 'Carico la foto…');
    try {
      const quando = await dataScatto(file), mini = await rimpicciolisci(file, 360, .7), foto = await rimpicciolisci(file, 1600, .82);
      const dati = await new Blob([mini, foto]).arrayBuffer();
      await op('readwrite', s => s.put({ id: uuid(), album: 1, codice, quando, mini: mini.byteLength, dati }));
    } catch { rotte++; }
  }
  await svuota(); await leggiAlbum(); if (vista === 'album' && !dlg.open) vAlbum(1);
  avviso(rotte ? `${rotte === 1 ? 'Una foto non si legge' : rotte + ' foto non si leggono'}. Le altre sono a posto.` : coda.some(f => f.album) ? 'Le foto partono appena torna la rete.' : 'Fatto, sono nell’album!');
}
const urlMini = new Map();
const vedeMini = new IntersectionObserver(voci => voci.forEach(async ({ isIntersecting, target: t }) => {
  if (!isIntersecting) return;
  vedeMini.unobserve(t); const id = t.dataset.m;
  try { if (!urlMini.has(id)) urlMini.set(id, api('mini/' + id).then(r => r.blob()).then(URL.createObjectURL)); t.src = await urlMini.get(id); }
  catch { urlMini.delete(id); }
}), { rootMargin: '300px' });
async function vAlbum(letto) {
  const lista = A?.foto || [], attesa = coda.filter(f => f.album).length, gruppi = {};
  for (const f of lista) (gruppi[giornoDi(f.ts)] ||= []).push(f);
  const nome = g => { const t = new Date(g + 'T12:00').toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }); return t[0].toUpperCase() + t.slice(1); };
  main.innerHTML = `${C.ospite ? '<p class="marca">Giovannini Travel</p><h1>Venezia 2027</h1><p>Le foto del nostro viaggio.</p>' : `<h1>Album di famiglia</h1><p>Mettete qui le foto più belle: le vedono tutti.</p><label class="b oro largo foto">Aggiungi foto<input type="file" accept="image/*" multiple id="agg"></label>`}
  ${attesa ? `<div class="attesa">${attesa === 1 ? '1 foto parte' : attesa + ' foto partono'} appena torna la rete.</div>` : ''}
  ${Object.entries(gruppi).map(([g, v]) => `<h2>${nome(g)}</h2><div class="griglia">${v.map(f => `<button data-a="${f.id}" aria-label="Foto di ${es(f.chi)}"><img data-m="${f.id}" alt=""></button>`).join('')}</div>`).join('') || `<p class="nota">${C.ospite ? 'Ancora nessuna foto.' : 'Ancora nessuna foto. Chi mette la prima?'}</p>`}
  ${io?.arbitro && !C.ospite && A ? `<h2>Per i parenti</h2><p>${A.aperto ? '<b>L’album è aperto.</b> Chi ha il link vede tutte le foto dell’album, e nient’altro.' : 'L’album è chiuso: lo vedete solo voi. Quando lo apri, puoi mandare ai parenti un link che mostra solo le foto.'}</p>${A.aperto ? '<button class="b largo" id="manda">Manda il link</button>' : ''}<button class="b vuoto largo" id="apre">${A.aperto ? 'Chiudi l’album ai parenti' : 'Apri l’album ai parenti'}</button><h2>Foto dei leoni</h2><p>Fallo a gioco finito: nell’album le vedono tutte e due le squadre.</p><button class="b vuoto largo" id="porta">Metti i leoni nell’album</button>` : ''}
  ${C.ospite ? GES : ''}`;
  main.querySelectorAll('[data-m]').forEach(i => vedeMini.observe(i));
  main.querySelectorAll('[data-a]').forEach(b => b.onclick = () => apriAlbum(lista.findIndex(f => f.id === b.dataset.a)));
  if ($('#agg')) $('#agg').onchange = e => { const f = [...e.target.files]; if (f.length) inAlbum(f); };
  const ordina = async o => { await comando(o); await leggiAlbum(); vAlbum(1); };
  if ($('#apre')) $('#apre').onclick = () => ordina({ azione: 'condividi', valore: !A.aperto });
  if ($('#porta')) $('#porta').onclick = () => ordina({ azione: 'leoniAlbum' });
  if ($('#manda')) $('#manda').onclick = async () => {
    const url = `${location.origin}/#${A.codice}`;
    try { if (navigator.share) await navigator.share({ title: 'Venezia 2027', text: 'Le foto del nostro viaggio a Venezia', url }); else { await navigator.clipboard.writeText(url); avviso('Link copiato.'); } } catch { /* annullato */ }
  };
  if (!letto) { const prima = JSON.stringify(A); if (await leggiAlbum() && JSON.stringify(A) !== prima && (C.ospite || vista === 'album') && !dlg.open) vAlbum(1); }
}
function apriAlbum(n) {
  const lista = A.foto, f = lista[n]; if (!f) return;
  dlg.className = 'album';
  dlg.innerHTML = `<img alt="Foto di ${es(f.chi)}"><p><b>${es(f.nota || f.chi)}</b>, ${new Date(f.ts).toLocaleDateString('it-IT', { timeZone: ROMA })} alle ${oraDi(f.ts).slice(0, 5)}${f.nota ? `, foto di ${es(f.chi)}` : ''}</p><div class="tasti"><button class="b vuoto" id="pre" ${n ? '' : 'disabled'}>Indietro</button><button class="b vuoto" id="pro" ${lista[n + 1] ? '' : 'disabled'}>Avanti</button></div><button class="b largo oro" id="salva">Salva o condividi</button>${!C.ospite && (io.arbitro || io.nome === f.chi) ? '<button class="b vuoto largo" id="via">Togli dall’album</button>' : ''}<button class="b largo" data-x>Chiudi</button>`;
  const i = $('img', dlg); i.dataset.f = f.id; metti(i);
  $('#pre').onclick = () => apriAlbum(n - 1); $('#pro').onclick = () => apriAlbum(n + 1);
  $('#salva').onclick = async () => {
    try {
      const b = await (await fetch(await urlFoto.get(f.id))).blob(), file = new File([b], `venezia-${giornoDi(f.ts)}-${f.id.slice(0, 4)}.jpg`, { type: 'image/jpeg' });
      if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] });
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
    } catch (e) { if (e.name !== 'AbortError') avviso('Non riuscito. Riprova.'); }
  };
  if ($('#via')) $('#via').onclick = e => {
    if (!e.target.dataset.ok) { e.target.dataset.ok = 1; e.target.textContent = 'Sicuro? Tocca ancora per toglierla'; return; }
    api('album/togli?' + new URLSearchParams({ id: f.id, chi: io.nome }), { method: 'POST' }).then(leggiAlbum).then(() => { dlg.close(); vAlbum(1); }, x => avviso(x.message));
  };
  dlg.querySelectorAll('[data-x]').forEach(b => b.onclick = () => dlg.close());
  if (!dlg.open) dlg.showModal(); else dlg.scrollTop = 0;
}

addEventListener('online', () => svuota().then(aggiorna).then(ridisegnaGioco));
addEventListener('hashchange', () => { codice = decodeURIComponent(location.hash.slice(1)) || codice; avvia(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (C?.ospite) return vAlbum(); if (io && C) svuota().then(aggiorna).then(ridisegnaGioco); });
setInterval(async () => { if (document.hidden || !io || nav.hidden) return; if (coda.length) await svuota(); if (vista === 'album' && !dlg.open) { const p = JSON.stringify(A); if (await leggiAlbum() && JSON.stringify(A) !== p && vista === 'album' && !dlg.open) vAlbum(1); } if (vista === 'leoni' && !dlg.open) { const p = JSON.stringify([S?.voci, S?.leoni]); if (await aggiorna() && JSON.stringify([S.voci, S.leoni]) !== p) ridisegnaGioco(); } }, 15000);
if (navigator.serviceWorker?.controller) navigator.serviceWorker.addEventListener('controllerchange', () => { if (!dlg.open) location.reload(); }, { once: true });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
avvia();
