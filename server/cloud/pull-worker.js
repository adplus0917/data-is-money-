'use strict';
// ============================================================
// Door 1 — server-to-server pull worker (server/cloud/pull-worker.js).
// Copies the files a seller selected in their own cloud (Google
// Drive / Dropbox, read-only grant) into the vault STAGING bucket,
// computing SHA-256 while the bytes stream. Each completed file
// becomes an ordinary upload_files row in state 'in_staging' —
// from there the EXISTING ingest worker (vault/ingest-worker.js)
// does hash re-verification, ClamAV, format check, master copy or
// quarantine. This worker builds no parallel pipeline; it only
// changes how bytes reach staging.
//
// Rules that bind this worker:
//  - Revocation is checked at every file boundary: if the seller
//    disconnects mid-pull, the pull halts before the next file.
//  - A file is recorded ONLY after its copy completes and the byte
//    count matches the provider's declared size. A partial copy
//    leaves no upload_files row (any orphan staging object expires
//    with the bucket's 7-day lifecycle).
//  - Tokens are decrypted in memory only, refreshed when expired,
//    and never logged.
// Runs inside the web process (started by server/cloud/routes.js)
// or standalone: node server/cloud/pull-worker.js
// ============================================================
const crypto = require('crypto');
const path = require('path');
const { Transform } = require('stream');
const s3 = require('../../vault/lib/s3');
const jobs = require('../../vault/lib/jobs');
const { audit } = require('../../vault/lib/audit');
const { getProvider } = require('./providers');
const tokens = require('./tokens');

const ACTOR = 'worker:cloud-pull';

async function freshAccessToken(pool, conn, env) {
  const stored = tokens.decrypt(conn.token_cipher, env);
  if (!stored || !stored.accessToken) { const e = new Error('connection has no usable token'); e.code = 'door1_no_token'; throw e; }
  const stale = stored.expiresAt && Date.now() > stored.expiresAt - 60e3;
  if (!stale || !stored.refreshToken) return { accessToken: stored.accessToken, stored };
  const provider = getProvider(conn.provider, env);
  const next = await provider.refresh(stored.refreshToken);
  const updated = {
    ...stored,
    accessToken: next.accessToken,
    expiresAt: next.expiresIn ? Date.now() + next.expiresIn * 1000 : null,
  };
  await pool.query(`UPDATE cloud_connections SET token_cipher=$2, updated_at=now() WHERE id=$1`,
    [conn.id, tokens.encrypt(updated, env)]);
  return { accessToken: updated.accessToken, stored: updated };
}

async function runPull(pool, pullId, env = process.env) {
  const staging = s3.need('staging');
  const { rows: [pull] } = await pool.query(`SELECT * FROM cloud_pulls WHERE id=$1`, [pullId]);
  if (!pull) return { missing: true };
  if (!['queued', 'running'].includes(pull.status)) return { skipped: pull.status };

  const { rows: [conn] } = await pool.query(`SELECT * FROM cloud_connections WHERE id=$1`, [pull.connection_id]);
  if (!conn || conn.status !== 'connected') {
    await pool.query(`UPDATE cloud_pulls SET status='halted', finished_at=now(), error=$2 WHERE id=$1`,
      [pullId, 'cloud connection is not active']);
    await audit(pool, { actor: ACTOR, action: 'cloud.pull_halted', folio: pull.folio, detail: { pull: pullId, reason: 'connection not active' } });
    return { halted: true };
  }
  const provider = getProvider(conn.provider, env);
  if (!provider || !provider.configured) {
    await pool.query(`UPDATE cloud_pulls SET status='failed', finished_at=now(), error=$2 WHERE id=$1`,
      [pullId, `provider ${conn.provider} is not configured`]);
    return { failed: true };
  }

  await pool.query(`UPDATE cloud_pulls SET status='running', started_at=coalesce(started_at, now()) WHERE id=$1`, [pullId]);
  await pool.query(`UPDATE cloud_connections SET last_pull_at=now() WHERE id=$1`, [conn.id]);
  await audit(pool, { actor: ACTOR, action: 'cloud.pull_started', folio: pull.folio, detail: { pull: pullId, provider: conn.provider, files: pull.total_files, bytes: pull.total_bytes } });

  let access;
  try { access = await freshAccessToken(pool, conn, env); }
  catch (e) {
    await pool.query(`UPDATE cloud_pulls SET status='failed', finished_at=now(), error=$2 WHERE id=$1`, [pullId, 'token refresh failed']);
    await pool.query(`UPDATE cloud_connections SET status='error', updated_at=now() WHERE id=$1`, [conn.id]);
    await audit(pool, { actor: ACTOR, action: 'cloud.pull_failed', folio: pull.folio, detail: { pull: pullId, reason: 'token refresh failed' } });
    return { failed: true };
  }

  const summary = { staged: 0, failed: 0, skipped: 0, bytes: 0, halted: false };
  const { rows: files } = await pool.query(
    `SELECT * FROM cloud_pull_files WHERE pull_id=$1 AND state IN ('pending','copying') ORDER BY created_at`, [pullId]);

  for (const f of files) {
    // Revocation boundary: the seller's disconnect stops the pull here,
    // before another byte moves.
    const { rows: [c2] } = await pool.query(`SELECT status FROM cloud_connections WHERE id=$1`, [conn.id]);
    if (!c2 || c2.status !== 'connected') {
      await pool.query(`UPDATE cloud_pulls SET status='halted', finished_at=now(), error='disconnected by seller' WHERE id=$1`, [pullId]);
      await audit(pool, { actor: ACTOR, action: 'cloud.pull_halted', folio: pull.folio, detail: { pull: pullId, reason: 'disconnected by seller', staged: summary.staged } });
      summary.halted = true;
      return summary;
    }
    await pool.query(`UPDATE cloud_pull_files SET state='copying', updated_at=now() WHERE id=$1`, [f.id]);
    try {
      const uploadFileId = crypto.randomUUID();
      const key = `${pull.folio}/${uploadFileId}`;
      const dl = await provider.openDownload(access.accessToken, f.source_id);
      const hash = crypto.createHash('sha256');
      let counted = 0;
      const meter = new Transform({
        transform(chunk, _enc, cb) { hash.update(chunk); counted += chunk.length; cb(null, chunk); },
      });
      dl.stream.pipe(meter);
      await staging.put(key, meter, {
        contentType: dl.mimeType || 'application/octet-stream',
        metadata: { folio: pull.folio, file: uploadFileId, via: 'door1' },
      });
      const sha256 = hash.digest('hex');
      if (f.size_bytes != null && counted !== Number(f.size_bytes)) {
        try { await staging.del(key); } catch { /* PUT-only keys in prod: orphan expires with staging lifecycle */ }
        throw new Error(`size mismatch: provider declared ${f.size_bytes} bytes, copy received ${counted}`);
      }
      await pool.query(
        `INSERT INTO upload_files (id, folio, kind, original_name, ext, size_bytes, staging_key, sha256_upload, scan_status, status, staged_at)
         VALUES ($1,$2,'corpus',$3,$4,$5,$6,$7,'pending','in_staging',now())`,
        [uploadFileId, pull.folio, f.name, f.ext, counted, key, sha256]);
      await pool.query(
        `UPDATE cloud_pull_files SET state='staged', upload_file_id=$2, sha256=$3, size_bytes=$4, updated_at=now() WHERE id=$1`,
        [f.id, uploadFileId, sha256, counted]);
      await pool.query(`UPDATE cloud_pulls SET done_files=done_files+1, done_bytes=done_bytes+$2 WHERE id=$1`, [pullId, counted]);
      await audit(pool, { actor: ACTOR, action: 'cloud.file_staged', folio: pull.folio, detail: { pull: pullId, file: uploadFileId, name: f.name, size: counted, sha256 } });
      summary.staged++; summary.bytes += counted;
    } catch (e) {
      await pool.query(`UPDATE cloud_pull_files SET state='failed', detail=$2, updated_at=now() WHERE id=$1`,
        [f.id, String(e.message || e).slice(0, 300)]);
      await audit(pool, { actor: ACTOR, action: 'cloud.file_failed', folio: pull.folio, detail: { pull: pullId, name: f.name, reason: String(e.message || e).slice(0, 300) } });
      summary.failed++;
    }
  }

  const attempted = summary.staged + summary.failed;
  const finalStatus = attempted && !summary.staged ? 'failed' : 'done';
  await pool.query(`UPDATE cloud_pulls SET status=$2, finished_at=now(), error=$3 WHERE id=$1`,
    [pullId, finalStatus, summary.failed ? `${summary.failed} file(s) failed to copy` : null]);
  await audit(pool, { actor: ACTOR, action: finalStatus === 'done' ? 'cloud.pull_done' : 'cloud.pull_failed', folio: pull.folio, detail: { pull: pullId, ...summary } });
  return summary;
}

/* Poll the shared jobs queue for cloud_pull jobs (same queue the
   viewing builder uses; FOR UPDATE SKIP LOCKED in vault/lib/jobs). */
function startPoller(pool, env = process.env, intervalMs = 5000) {
  let busy = false, stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      await jobs.recover(pool);
      const job = await jobs.claim(pool, ['cloud_pull']);
      if (job) {
        try { await runPull(pool, job.payload.pullId, env); await jobs.done(pool, job.id); }
        catch (e) { console.error('cloud pull job failed:', e.message); await jobs.fail(pool, job, e); }
      }
    } catch (e) { console.error('cloud pull poll error:', e.message); }
    busy = false;
  };
  const timer = setInterval(tick, intervalMs);
  tick();
  return () => { stopped = true; clearInterval(timer); };
}

if (require.main === module) {
  const pg = require('../../vault/lib/pg');
  const pool = pg();
  s3.need('staging');
  console.log('cloud pull worker up · polling the jobs queue for cloud_pull');
  startPoller(pool);
}

module.exports = { runPull, startPoller, freshAccessToken };
