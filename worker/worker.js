// Server dell'app: serve i file di /app dal repository e gestisce foto e punti.
// Binding: DB (D1), FOTO (KV), CODICI (un codice per persona), CODICE_ARBITRO e CODICE_ALBUM (segreti).
const REPO = 'https://raw.githubusercontent.com/giovanninidavid/Venezia-2027/main/app';
const TIPI = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', jpg: 'image/jpeg', png: 'image/png', woff2: 'font/woff2', webmanifest: 'application/manifest+json' };
const SQUADRE = ['maschi', 'femmine'];
const TIPI_LEONE = ['senza', 'aperto', 'chiuso'];
const UUID = /^[0-9a-f-]{36}$/;
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function uguali(a, b) {
  const h = s => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  const [x, y] = await Promise.all([h(a), h(b)]);
  return crypto.subtle.timingSafeEqual(x, y);
}

async function contenuti(env) {
  const r = await env.DB.prepare("SELECT v FROM meta WHERE k='contenuti'").first();
  return r ? JSON.parse(r.v) : { leoni: [] };
}

// Leoni: primo 2 punti (4 se il libro e' chiuso), secondo 1. Tesori: 3 punti a ogni squadra.
export function classifica(leoni, foto) {
  const punti = { maschi: 0, femmine: 0 }, voci = [];
  for (const l of leoni) {
    const prime = SQUADRE.map(s => foto.filter(f => f.ok && f.leone === l.id && f.squadra === s).sort((a, b) => a.ts - b.ts)[0]).filter(Boolean).sort((a, b) => a.ts - b.ts);
    prime.forEach((f, i) => {
      const p = l.tipo === 'tesoro' ? 3 : i ? 1 : l.chiuso ? 4 : 2;
      punti[f.squadra] += p;
      voci.push({ leone: l.id, squadra: f.squadra, foto: f.id, punti: p, ts: f.ts });
    });
  }
  return { punti, voci };
}

// Chi e' lo decide il codice del suo link, non quello che manda il telefono.
async function persona(env, cod) {
  let nome = null;
  for (const [n, c] of Object.entries(JSON.parse(env.CODICI))) if (await uguali(cod, c)) nome = n;
  return nome && (await contenuti(env)).persone.find(x => x.nome === nome && !x.arbitro);
}

async function stato(env, arbitro) {
  const [f, l] = await Promise.all([env.DB.prepare('SELECT id,leone,squadra,chi,ts,tardi,ok,lat,lon,prec FROM foto ORDER BY ts').all(), env.DB.prepare('SELECT id,nome,chiuso FROM leoni ORDER BY ts').all()]);
  const leoni = l.results.map(x => ({ id: x.id, tipo: x.nome, chiuso: !!x.chiuso }));
  if (!arbitro) for (const x of f.results) { delete x.lat; delete x.lon; delete x.prec; }
  return { ora: Date.now(), ...classifica(leoni, f.results), foto: f.results, leoni };
}

// I tesori (tipo t-...) stanno nell'elenco dei contenuti. Le altre: ogni foto e' un leone nuovo (in leoni.nome il tipo di libro); l'arbitro unisce quelle dello stesso leone.
async function carica(req, env, q, io) {
  if (io && (!io.squadra || io.vedetta)) return json({ errore: 'Fotografano solo i capitani' }, 403);
  const id = q.get('id') || '', tipo = TIPI_LEONE.includes(q.get('tipo')) ? q.get('tipo') : 'senza', squadra = io ? io.squadra : q.get('squadra'), chi = io ? io.nome : 'David';
  const eta = Math.min(Math.max(Number(q.get('eta')) || 0, 0), 3 * 864e5);
  if (!UUID.test(id) || !SQUADRE.includes(squadra)) return json({ errore: 'Dati mancanti' }, 400);
  const t = q.get('tipo') || '', tesoro = t.startsWith('t-');
  if (tesoro && !(await contenuti(env)).tesori?.some(x => 't-' + x.id === t)) return json({ errore: 'Tesoro sconosciuto' }, 400);
  const gruppo = tesoro ? t : id;
  const [lat, lon, prec] = ['lat', 'lon', 'prec'].map(k => q.has(k) ? Number(q.get(k)) : NaN);
  const pos = Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon, Number.isFinite(prec) ? Math.round(prec) : null] : [null, null, null];
  if (Number(req.headers.get('content-length')) > 2e6) return json({ errore: 'Foto troppo grande' }, 413);
  const dati = await req.arrayBuffer();
  const b = new Uint8Array(dati);
  if (dati.byteLength > 2e6 || b[0] !== 0xff || b[1] !== 0xd8) return json({ errore: 'Serve una foto JPEG' }, 400);
  const ts = Date.now() - Math.round(eta);
  await env.FOTO.put(id, dati);
  // Se la stessa foto arriva due volte non cambia nulla.
  if (await env.DB.prepare('SELECT 1 FROM foto WHERE id=?').bind(id).first()) return json({ ok: true, ts });
  const cmd = [env.DB.prepare('INSERT OR IGNORE INTO leoni(id,nome,chiuso,ts) VALUES(?,?,?,?)').bind(gruppo, tesoro ? 'tesoro' : tipo, tipo === 'chiuso' ? 1 : 0, ts)];
  cmd.push(env.DB.prepare('INSERT OR IGNORE INTO foto(id,leone,squadra,chi,ts,tardi,ok,lat,lon,prec) VALUES(?,?,?,?,?,?,1,?,?,?)').bind(id, gruppo, squadra, chi, ts, eta > 60000 ? 1 : 0, ...pos));
  await env.DB.batch(cmd);
  return json({ ok: true, ts });
}

// Album: nel corpo prima la miniatura (lunga q.mini byte), poi la foto.
async function caricaAlbum(req, env, q, chi) {
  const id = q.get('id') || '', n = Number(q.get('mini')) || 0, adesso = Date.now();
  if (!UUID.test(id)) return json({ errore: 'Dati mancanti' }, 400);
  if (Number(req.headers.get('content-length')) > 3e6) return json({ errore: 'Foto troppo grande' }, 413);
  const dati = await req.arrayBuffer(), jpeg = i => { const b = new Uint8Array(dati, i, 2); return b[0] === 0xff && b[1] === 0xd8; };
  if (!(n > 1 && n < 2e5 && dati.byteLength > n + 2 && dati.byteLength < 3e6 && jpeg(0) && jpeg(n))) return json({ errore: 'Serve una foto JPEG' }, 400);
  let ts = Math.round(Number(q.get('ts')));
  if (!(ts > 1577836800000 && ts < adesso + 864e5)) ts = adesso;
  await Promise.all([env.FOTO.put(id, dati.slice(n)), env.FOTO.put('m-' + id, dati.slice(0, n))]);
  await env.DB.prepare('INSERT OR IGNORE INTO album(id,chi,ts) VALUES(?,?,?)').bind(id, chi, ts).run();
  return json({ ok: true });
}

async function togliAlbum(env, q, chi, arbitro) {
  const id = q.get('id') || '';
  const r = await env.DB.prepare('DELETE FROM album WHERE id=? AND (chi=? OR ?)').bind(id, chi, arbitro ? 1 : 0).run();
  if (!r.meta.changes) return json({ errore: 'Può toglierla solo chi l’ha messa' }, 403);
  const gioco = await env.DB.prepare('SELECT 1 FROM foto WHERE id=?').bind(id).first();
  await Promise.all([env.FOTO.delete('m-' + id), gioco ? null : env.FOTO.delete(id)]);
  return json({ ok: true });
}

const condiviso = async env => (await env.DB.prepare("SELECT v FROM meta WHERE k='condiviso'").first())?.v === '1';

async function comanda(req, env) {
  const { azione, id, valore } = await req.json();
  if (azione === 'valida') await env.DB.prepare('UPDATE foto SET ok=? WHERE id=?').bind(valore ? 1 : 0, id).run();
  else if (azione === 'tipo' && TIPI_LEONE.includes(valore)) await env.DB.prepare('UPDATE leoni SET nome=?,chiuso=? WHERE id=? AND nome<>\'tesoro\'').bind(valore, valore === 'chiuso' ? 1 : 0, String(id)).run();
  else if (azione === 'unisci') await env.DB.batch([
    // id e valore sono due leoni: le foto del primo passano al secondo.
    env.DB.prepare('UPDATE foto SET leone=?1 WHERE leone=?2 AND EXISTS(SELECT 1 FROM leoni WHERE id=?1)').bind(String(valore), String(id)),
    env.DB.prepare('DELETE FROM leoni WHERE id NOT IN (SELECT leone FROM foto)'),
  ]);
  else if (azione === 'separa') {
    const nuovo = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO leoni(id,nome,chiuso,ts) SELECT ?,l.nome,l.chiuso,f.ts FROM foto f JOIN leoni l ON l.id=f.leone WHERE f.id=?').bind(nuovo, String(id)),
      env.DB.prepare('UPDATE foto SET leone=? WHERE id=?').bind(nuovo, String(id)),
      env.DB.prepare('DELETE FROM leoni WHERE id NOT IN (SELECT leone FROM foto)'),
    ]);
  }
  else if (azione === 'condividi') await env.DB.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('condiviso',?)").bind(valore ? '1' : '0').run();
  else if (azione === 'leoniAlbum') {
    const [f, l] = await Promise.all([env.DB.prepare('SELECT id,leone,chi,ts FROM foto WHERE ok=1').all(), env.DB.prepare('SELECT id,nome FROM leoni').all()]);
    const testi = { senza: 'Leone senza libro', aperto: 'Leone con il libro aperto', chiuso: 'Leone con il libro chiuso' };
    const nomi = Object.fromEntries(l.results.map(x => [x.id, testi[x.nome]]));
    for (const x of (await contenuti(env)).tesori || []) nomi['t-' + x.id] = x.tit;
    if (f.results.length) await env.DB.batch(f.results.map(x => env.DB.prepare('INSERT OR IGNORE INTO album(id,chi,ts,nota) VALUES(?,?,?,?)').bind(x.id, x.chi, x.ts, nomi[x.leone] || null)));
  } else if (azione === 'azzera') {
    // Le foto gia' messe nell'album restano.
    const f = await env.DB.prepare('SELECT id FROM foto WHERE id NOT IN (SELECT id FROM album) LIMIT 900').all();
    await env.DB.batch([env.DB.prepare('DELETE FROM foto'), env.DB.prepare('DELETE FROM leoni')]);
    await Promise.all(f.results.map(x => env.FOTO.delete(x.id)));
  } else return json({ errore: 'Comando sconosciuto' }, 400);
  return json({ ok: true });
}

async function statico(path) {
  if (path === '/') path = '/index.html';
  const est = path.split('.').pop();
  if (!/^\/[\w\/-]+\.\w+$/.test(path) || !TIPI[est]) return new Response('Non trovato', { status: 404 });
  const r = await fetch(REPO + path, { cf: { cacheTtlByStatus: { '200-299': 120, '400-599': 0 } } });
  if (!r.ok) return new Response('Non trovato', { status: r.status === 404 ? 404 : 502 });
  return new Response(r.body, { headers: { 'content-type': TIPI[est], 'cache-control': 'no-cache', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    try {
      if (!p.startsWith('/api/')) return req.method === 'GET' ? await statico(p) : json({ errore: 'No' }, 405);
      const cod = req.headers.get('x-codice') || '';
      const arbitro = await uguali(cod, env.CODICE_ARBITRO);
      const ospite = !arbitro && !!env.CODICE_ALBUM && await uguali(cod, env.CODICE_ALBUM);
      const io = arbitro || ospite ? null : await persona(env, cod), chi = io ? io.nome : 'David';
      if (!arbitro && !ospite && !io) return json({ errore: 'Codice sbagliato' }, 401);
      const idFoto = /^\/api\/(foto|mini)\//.test(p) && UUID.test(p.slice(10)) ? p.slice(10) : null;
      // I parenti vedono solo l'album, e solo quando l'arbitro lo apre.
      if (ospite) {
        if (!await condiviso(env)) return json({ errore: 'L’album non è aperto' }, 403);
        if (req.method !== 'GET') return json({ errore: 'No' }, 403);
        if (p === '/api/contenuti') return json({ ospite: true });
        if (p !== '/api/album' && !(idFoto && await env.DB.prepare('SELECT 1 FROM album WHERE id=?').bind(idFoto).first())) return json({ errore: 'No' }, 403);
      }
      if (req.method === 'GET' && p === '/api/album') {
        const f = await env.DB.prepare('SELECT id,chi,ts,nota FROM album ORDER BY ts').all();
        return json({ foto: f.results, ...(arbitro ? { aperto: await condiviso(env), codice: env.CODICE_ALBUM } : {}) });
      }
      if (req.method === 'POST' && p === '/api/album') return await caricaAlbum(req, env, url.searchParams, chi);
      if (req.method === 'POST' && p === '/api/album/togli') return await togliAlbum(env, url.searchParams, chi, arbitro);
      if (req.method === 'GET' && p === '/api/contenuti') {
        const c = await contenuti(env);
        // I leoni che conosciamo li vede solo l'arbitro.
        if (!arbitro) { delete c.segreto; delete c.leoni; }
        return json({ ...c, persone: c.persone.filter(x => x.nome === chi), arbitro });
      }
      if (req.method === 'GET' && p === '/api/stato') return json(await stato(env, arbitro));
      if (req.method === 'POST' && p === '/api/foto') return await carica(req, env, url.searchParams, io);
      if (req.method === 'GET' && idFoto) {
        const f = (p.startsWith('/api/mini/') && await env.FOTO.get('m-' + idFoto, 'stream')) || await env.FOTO.get(idFoto, 'stream');
        return f ? new Response(f, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=604800' } }) : json({ errore: 'Foto non trovata' }, 404);
      }
      if (req.method === 'POST' && p === '/api/arbitro') return arbitro ? await comanda(req, env) : json({ errore: 'Solo l’arbitro' }, 403);
      return json({ errore: 'Non trovato' }, 404);
    } catch (e) {
      console.error(JSON.stringify({ percorso: p, errore: String(e) }));
      return json({ errore: 'Errore del server' }, 500);
    }
  },
};
