'use strict';
// ============================================================
// Door 1 — one-link cloud connect, website routes
// (server/cloud/routes.js). Mounted by server/index.js AFTER the
// vault routes; active only when the vault is active (Postgres +
// staging) AND DOOR1_ENABLED=1 AND DOOR1_TOKEN_KEY +
// DOOR1_STATE_SECRET are set. If anything is missing the module
// mounts DISABLED and every route 404s — Door 1 can never take
// the site down.
//
// Seller flow (all seller calls carry the same X-Upload-Token as
// the existing delivery page — the token alone identifies the
// folio):
//   GET  /api/submissions/:folio/cloud/status
//   POST /api/submissions/:folio/cloud/:provider/connect  → { url }
//   GET  /cloud/callback/:provider   (OAuth return; signed state)
//   GET  /api/submissions/:folio/cloud/:provider/browse?folder=<id>
//   POST /api/submissions/:folio/cloud/pulls              → start a pull
//   GET  /api/submissions/:folio/cloud/pulls/:pullId      → progress
//   POST /api/submissions/:folio/cloud/:provider/disconnect
//
// ANDREW'S GATE (binding): no connection, browsing or transfer for
// a real seller until the signed purchase paper is on file — the
// submission status must be Firmado or beyond. Test folios listed
// in DOOR1_TEST_FOLIOS bypass the gate ONLY when
// DOOR1_TEST_MODE=1. OAuth scopes are READ-ONLY, fixed in
// server/cloud/providers.js (READONLY_SCOPES).
// ============================================================
const crypto = require('crypto');
const path = require('path');
const s3 = require('../../vault/lib/s3');
const jobs = require('../../vault/lib/jobs');
const { audit, sha } = require('../../vault/lib/audit');
const storage = require('../storage');
const { getProvider, listProviders } = require('./providers');
const tokens = require('./tokens');
const { startPoller, freshAccessToken } = require('./pull-worker');

const ALLOWED = storage.ALLOWED;                       // ['.pdf', '.xlsx', ...]
const extOf = (n) => path.extname(String(n || '')).toLowerCase().replace(/^\./, '');
const PAPER_OK = ['Firmado', 'Muestra recibida', 'Verificado', 'Pagado', 'En el vault'];
const STATE_TTL_MS = 10 * 60e3;

function testFolios(env) {
  return String(env.DOOR1_TEST_FOLIOS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

async function paperGate(pool, folio, env) {
  const { rows: [s] } = await pool.query(`SELECT status FROM submissions WHERE folio=$1`, [folio]);
  if (!s) return { ok: false, reason: 'folio not found' };
  if (PAPER_OK.includes(s.status)) return { ok: true, via: 'signed paper on file' };
  if (env.DOOR1_TEST_MODE === '1' && testFolios(env).includes(folio)) return { ok: true, via: 'test mode' };
  return { ok: false, reason: 'signed purchase paper required before a cloud transfer' };
}

function signState(secret, obj) {
  const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function verifyState(secret, text) {
  const [body, sig] = String(text || '').split('.');
  if (!body || !sig) return null;
  const expect = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  let obj;
  try { obj = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!obj || !obj.folio || !obj.provider || !obj.exp || Date.now() > obj.exp) return null;
  return obj;
}

function resultPage(ok, titleEs, titleEn, bodyEs, bodyEn) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>DATA Patrimonio</title><link rel="stylesheet" href="/styles.css"></head>
<body><main class="wrap"><div class="card"><h2>${ok ? '✓' : '⚠'} ${titleEs} · ${titleEn}</h2><p class="sub">${bodyEs}<br>${bodyEn}</p></div></main></body></html>`;
}

module.exports = function mount(app, { db, limiter }) {
  const env = process.env;
  const pool = db && db.pool;
  let enabled = !!(pool && s3.role('staging') && env.DOOR1_ENABLED === '1' && env.DOOR1_STATE_SECRET);
  if (enabled) { try { tokens.keyFrom(env); } catch (e) { console.error('door1: disabled —', e.message); enabled = false; } }
  if (!enabled) {
    app.use('/cloud', (_req, res) => res.status(404).end());
    app.use('/api/submissions/:folio/cloud', (_req, res) => res.status(404).json({ error: 'not found' }));
    return { enabled: false };
  }
  const secret = env.DOOR1_STATE_SECRET;
  // Start the pull poller shortly after boot: db.init() applies the
  // schema (jobs table) during startup, and the poller must not race it.
  setTimeout(() => startPoller(pool, env), 3000).unref();
  console.log('door1: cloud connect enabled · providers:', listProviders(env).filter((p) => p.configured).map((p) => p.name).join(', ') || '(none configured)');

  async function tokenOk(req, res) {
    const folio = String(req.params.folio);
    const hash = await db.getUploadTokenHash(folio);
    const given = sha(String(req.get('X-Upload-Token') || ''));
    if (!hash || given.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(given))) {
      res.status(403).json({ error: 'upload link not valid' });
      return null;
    }
    return folio;
  }
  async function gateOk(req, res, folio) {
    const gate = await paperGate(pool, folio, env);
    if (!gate.ok) { res.status(403).json({ error: gate.reason, gate: false }); return null; }
    return gate;
  }
  async function connection(folio, provider) {
    const { rows: [c] } = await pool.query(
      `SELECT * FROM cloud_connections WHERE folio=$1 AND provider=$2`, [folio, provider]);
    return c || null;
  }

  /* ---------- status: providers, connections, gate, recent pulls ---------- */
  app.get('/api/submissions/:folio/cloud/status', limiter(60, 10 * 60e3), async (req, res) => {
    const folio = await tokenOk(req, res); if (!folio) return;
    const gate = await paperGate(pool, folio, env);
    const { rows: conns } = await pool.query(
      `SELECT provider, account_label, status, updated_at, last_pull_at FROM cloud_connections WHERE folio=$1`, [folio]);
    const { rows: pulls } = await pool.query(
      `SELECT id, status, total_files, total_bytes, done_files, done_bytes, error, created_at, finished_at FROM cloud_pulls WHERE folio=$1 ORDER BY created_at DESC LIMIT 10`, [folio]);
    res.json({
      gate,
      providers: listProviders(env).map((p) => ({
        ...p,
        connection: conns.find((c) => c.provider === p.name) || null,
      })),
      pulls,
    });
  });

  /* ---------- step 1: begin OAuth (returns the provider URL) ---------- */
  app.post('/api/submissions/:folio/cloud/:provider/connect', limiter(20, 10 * 60e3), async (req, res) => {
    const folio = await tokenOk(req, res); if (!folio) return;
    if (!await gateOk(req, res, folio)) return;
    const provider = getProvider(req.params.provider, env);
    if (!provider) return res.status(404).json({ error: 'unknown provider' });
    if (!provider.configured) return res.status(503).json({ error: `${provider.label} is not available yet` });
    const state = signState(secret, { folio, provider: provider.name, nonce: crypto.randomBytes(8).toString('hex'), exp: Date.now() + STATE_TTL_MS });
    res.json({ url: provider.authUrl(state) });
  });

  /* ---------- mock grant (test mode only): skips the provider page ---------- */
  app.get('/cloud/mock-grant', (req, res) => {
    if (env.DOOR1_TEST_MODE !== '1') return res.status(404).end();
    const state = String(req.query.state || '');
    res.redirect(302, `/cloud/callback/mock?code=mock-code&state=${encodeURIComponent(state)}`);
  });

  /* ---------- step 2: OAuth return ---------- */
  app.get('/cloud/callback/:provider', async (req, res) => {
    const provider = getProvider(req.params.provider, env);
    const state = verifyState(secret, req.query.state);
    if (!provider || !state || state.provider !== provider.name) {
      return res.status(400).send(resultPage(false, 'Enlace no válido', 'Invalid link',
        'El enlace de conexión caducó o no es válido. Vuelve a tu página de entrega y toca Conectar de nuevo.',
        'The connection link expired or is not valid. Go back to your delivery page and tap Connect again.'));
    }
    if (req.query.error) {
      await audit(pool, { actor: 'seller:' + state.folio, action: 'cloud.connect_failed', folio: state.folio, detail: { provider: provider.name, reason: 'seller declined or provider error' } });
      return res.status(400).send(resultPage(false, 'Conexión cancelada', 'Connection cancelled',
        'No se conectó ninguna cuenta. Nada se copió.',
        'No account was connected. Nothing was copied.'));
    }
    try {
      const got = await provider.exchangeCode(String(req.query.code || ''));
      const existing = await connection(state.folio, provider.name);
      let refreshToken = got.refreshToken;
      if (!refreshToken && existing && existing.token_cipher) {
        try { refreshToken = tokens.decrypt(existing.token_cipher, env).refreshToken || null; } catch { /* keep null */ }
      }
      const cipher = tokens.encrypt({
        accessToken: got.accessToken,
        refreshToken,
        expiresAt: got.expiresIn ? Date.now() + got.expiresIn * 1000 : null,
      }, env);
      await pool.query(
        `INSERT INTO cloud_connections (id, folio, provider, account_label, status, token_cipher, scopes)
         VALUES ($1,$2,$3,$4,'connected',$5,$6)
         ON CONFLICT (folio, provider) DO UPDATE SET account_label=EXCLUDED.account_label, status='connected', token_cipher=EXCLUDED.token_cipher, scopes=EXCLUDED.scopes, updated_at=now()`,
        [crypto.randomUUID(), state.folio, provider.name, got.accountLabel || null, cipher, (got.scopes || []).join(' ')]);
      await audit(pool, { actor: 'seller:' + state.folio, action: 'cloud.connected', folio: state.folio, detail: { provider: provider.name, account: got.accountLabel || null } });
      res.send(resultPage(true, 'Cuenta conectada', 'Account connected',
        `${provider.label} quedó conectado con acceso de SOLO LECTURA. Vuelve a tu página de entrega para escoger las carpetas e iniciar la transferencia. Puedes cerrar esta pestaña.`,
        `${provider.label} is now connected with READ-ONLY access. Go back to your delivery page to pick the folders and start the transfer. You can close this tab.`));
    } catch (e) {
      console.error('door1 callback error:', e.code || e.message);
      await audit(pool, { actor: 'seller:' + state.folio, action: 'cloud.connect_failed', folio: state.folio, detail: { provider: provider.name, reason: e.code || 'exchange failed' } });
      res.status(502).send(resultPage(false, 'No se pudo conectar', 'Could not connect',
        'Algo falló al conectar tu cuenta. Nada se copió. Inténtalo de nuevo desde tu página de entrega.',
        'Something failed while connecting your account. Nothing was copied. Please try again from your delivery page.'));
    }
  });

  /* ---------- step 3: browse the seller's folders ---------- */
  app.get('/api/submissions/:folio/cloud/:provider/browse', limiter(60, 10 * 60e3), async (req, res) => {
    const folio = await tokenOk(req, res); if (!folio) return;
    if (!await gateOk(req, res, folio)) return;
    const provider = getProvider(req.params.provider, env);
    if (!provider || !provider.configured) return res.status(503).json({ error: 'provider not available' });
    const conn = await connection(folio, provider.name);
    if (!conn || conn.status !== 'connected') return res.status(409).json({ error: 'not connected' });
    try {
      const { accessToken } = await freshAccessToken(pool, conn, env);
      const folder = req.query.folder ? String(req.query.folder) : null;
      res.json(await provider.listFolder(accessToken, folder));
    } catch (e) {
      res.status(502).json({ error: 'could not list folders', code: e.code || 'provider_error' });
    }
  });

  /* ---------- step 4: start a pull (the transfer itself) ---------- */
  app.post('/api/submissions/:folio/cloud/pulls', limiter(20, 10 * 60e3), async (req, res) => {
    const folio = await tokenOk(req, res); if (!folio) return;
    if (!await gateOk(req, res, folio)) return;
    const { provider: providerName, selections } = req.body || {};
    const provider = getProvider(String(providerName || ''), env);
    if (!provider || !provider.configured) return res.status(503).json({ error: 'provider not available' });
    if (!Array.isArray(selections) || !selections.length) return res.status(400).json({ error: 'pick at least one folder or file' });
    const conn = await connection(folio, provider.name);
    if (!conn || conn.status !== 'connected') return res.status(409).json({ error: 'not connected' });

    let accessToken;
    try { ({ accessToken } = await freshAccessToken(pool, conn, env)); }
    catch { return res.status(502).json({ error: 'connection needs to be renewed — disconnect and connect again' }); }

    // Enumerate the selection into the transfer manifest.
    const found = new Map();   // source_id -> {id, path, name, size, mimeType, googleNative}
    try {
      for (const sel of selections.slice(0, 50)) {
        if (sel.kind === 'folder') {
          for (const f of await provider.listRecursive(accessToken, String(sel.id))) found.set(f.id, f);
        } else if (sel.kind === 'file') {
          found.set(String(sel.id), {
            id: String(sel.id), path: String(sel.name || sel.id), name: String(sel.name || sel.id),
            size: sel.size != null ? Number(sel.size) : null, mimeType: sel.mimeType || null,
            googleNative: !!sel.googleNative,
          });
        }
      }
    } catch (e) {
      return res.status(502).json({ error: 'could not read the selected folders', code: e.code || 'provider_error' });
    }
    if (!found.size) return res.status(400).json({ error: 'the selection contains no files' });

    const pullId = crypto.randomUUID();
    await pool.query(`INSERT INTO cloud_pulls (id, folio, connection_id, status) VALUES ($1,$2,$3,'queued')`, [pullId, folio, conn.id]);
    let totalFiles = 0, totalBytes = 0;
    const skipped = [];
    for (const f of found.values()) {
      const ext = extOf(f.name);
      let state = 'pending', detail = null;
      if (f.googleNative) { state = 'skipped'; detail = 'Google-native file (Docs/Sheets/Slides): not copied in this version — export it as PDF/Office and upload it, or ask the team'; }
      else if (!ALLOWED.includes('.' + ext)) { state = 'skipped'; detail = 'file type not accepted'; }
      if (state === 'skipped') skipped.push({ name: f.name, reason: detail });
      else { totalFiles++; totalBytes += Number(f.size || 0); }
      await pool.query(
        `INSERT INTO cloud_pull_files (id, pull_id, source_id, source_path, name, ext, size_bytes, state, detail)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [crypto.randomUUID(), pullId, f.id, String(f.path || f.name).slice(0, 1000), String(f.name).slice(0, 500), ext, f.size != null ? Number(f.size) : null, state, detail]);
    }
    await pool.query(`UPDATE cloud_pulls SET total_files=$2, total_bytes=$3 WHERE id=$1`, [pullId, totalFiles, totalBytes]);
    await jobs.enqueue(pool, 'cloud_pull', { pullId });
    await audit(pool, { actor: 'seller:' + folio, action: 'cloud.pull_created', folio, detail: { pull: pullId, provider: provider.name, files: totalFiles, bytes: totalBytes, skipped: skipped.length } });
    res.status(201).json({ pullId, totalFiles, totalBytes, skipped });
  });

  /* ---------- progress: the seller can leave and come back ---------- */
  app.get('/api/submissions/:folio/cloud/pulls/:pullId', limiter(120, 10 * 60e3), async (req, res) => {
    const folio = await tokenOk(req, res); if (!folio) return;
    const { rows: [pull] } = await pool.query(`SELECT * FROM cloud_pulls WHERE id=$1 AND folio=$2`, [req.params.pullId, folio]);
    if (!pull) return res.status(404).json({ error: 'pull not found' });
    const { rows: files } = await pool.query(
      `SELECT id, name, source_path, size_bytes, state, detail, sha256 FROM cloud_pull_files WHERE pull_id=$1 ORDER BY created_at`, [pull.id]);
    res.json({ pull, files });
  });

  /* ---------- disconnect / revoke (seller's, anytime) ---------- */
  app.post('/api/submissions/:folio/cloud/:provider/disconnect', limiter(20, 10 * 60e3), async (req, res) => {
    const folio = await tokenOk(req, res); if (!folio) return;
    const provider = getProvider(req.params.provider, env);
    if (!provider) return res.status(404).json({ error: 'unknown provider' });
    const conn = await connection(folio, provider.name);
    if (conn && conn.status === 'connected') {
      try {
        const stored = tokens.decrypt(conn.token_cipher, env);
        if (stored && stored.accessToken) await provider.revoke(stored.accessToken);
      } catch { /* best effort: local revoke below still applies */ }
      await pool.query(`UPDATE cloud_connections SET status='revoked', token_cipher='', updated_at=now() WHERE id=$1`, [conn.id]);
      await audit(pool, { actor: 'seller:' + folio, action: 'cloud.disconnected', folio, detail: { provider: provider.name } });
    }
    res.json({ ok: true });
  });

  return { enabled: true };
};
