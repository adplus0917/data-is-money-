'use strict';
// ============================================================
// Door 1 — OAuth token vault (server/cloud/tokens.js).
// Provider access/refresh tokens are stored in the database ONLY
// as AES-256-GCM ciphertext under DOOR1_TOKEN_KEY (base64, 32
// bytes). Plaintext tokens exist only in process memory while a
// pull is running. Nothing in this module logs — and callers must
// never log — token material.
//
// Format: v1.<iv base64url>.<auth tag base64url>.<ciphertext b64url>
// ============================================================
const crypto = require('crypto');

function keyFrom(env) {
  const raw = (env || process.env).DOOR1_TOKEN_KEY || '';
  let key = null;
  try { key = Buffer.from(raw, 'base64'); } catch { /* fall through */ }
  if (!key || key.length !== 32) {
    const err = new Error('DOOR1_TOKEN_KEY must be a base64-encoded 32-byte key (generate: openssl rand -base64 32)');
    err.code = 'door1_no_token_key';
    throw err;
  }
  return key;
}

function encrypt(obj, env) {
  const key = keyFrom(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const b = (buf) => buf.toString('base64url');
  return `v1.${b(iv)}.${b(tag)}.${b(ct)}`;
}

function decrypt(text, env) {
  if (!text) return null;
  const parts = String(text).split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') { const e = new Error('bad token cipher format'); e.code = 'door1_bad_cipher'; throw e; }
  const key = keyFrom(env);
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ct = Buffer.from(parts[3], 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

module.exports = { encrypt, decrypt, keyFrom };
