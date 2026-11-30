'use strict';
// ============================================================
// OAuth cloud-storage provider adapters for DATA Patrimonio
// "Door 1" (seller cloud connect).
//
// A seller connects their own cloud account (read-only) and
// picks a folder; the pull worker then walks that folder with
// these adapters and downloads the files the seller selected.
// This module is the ONLY place that talks to the providers'
// OAuth + file APIs. It holds no state and stores nothing —
// tokens are owned by the caller (routes / worker / DB layer).
//
// HARD PRODUCT RULE: read-only scopes only, ever. Google is
// requested with drive.readonly and Dropbox with
// files.metadata.read + files.content.read. No write scope may
// ever be added here; READONLY_SCOPES is exported so tests can
// assert exactly that.
//
// No npm dependencies: global fetch (Node >= 20) and
// node:stream / node:fs only.
//
// Config (env — pass an env object, normally process.env):
//   DOOR1_PUBLIC_BASE_URL      public base of this site, no path
//                              e.g. https://dataismoney.ai — the
//                              OAuth redirect URIs are built as
//                              <base>/cloud/callback/<provider>
//   GOOGLE_OAUTH_CLIENT_ID     Google OAuth client id
//   GOOGLE_OAUTH_CLIENT_SECRET Google OAuth client secret
//   DROPBOX_APP_KEY            Dropbox app key
//   DROPBOX_APP_SECRET         Dropbox app secret
//   DOOR1_TEST_MODE            '1' enables the mock provider
//   DOOR1_MOCK_ROOT            directory the mock provider serves
//                              as its cloud root (tests only)
//   DOOR1_MOCK_SLOW_MS         optional per-chunk delay for mock
//                              downloads, so tests can revoke a
//                              grant mid-pull
//
// Errors: thrown Errors carry err.code ('provider_http_<status>',
// 'provider_no_refresh_token', 'provider_network_error', ...)
// and a message that NEVER contains tokens or secrets — status
// codes and provider names only, never response bodies from
// token endpoints and never credential values.
// ============================================================
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');

const GOOGLE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const GOOGLE_NATIVE_PREFIX = 'application/vnd.google-apps.';

const READONLY_SCOPES = {
  google: ['https://www.googleapis.com/auth/drive.readonly'],
  dropbox: ['files.metadata.read', 'files.content.read'],
};

// ----------------------------------------------------------------
// Small helpers
// ----------------------------------------------------------------

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function httpError(providerLabel, status) {
  return makeError(
    `provider_http_${status}`,
    `${providerLabel} request failed with HTTP status ${status}`
  );
}

// fetch wrapper: a network failure becomes a typed, secret-free error.
async function doFetch(providerLabel, url, options) {
  try {
    return await fetch(url, options);
  } catch {
    throw makeError(
      'provider_network_error',
      `${providerLabel} request failed (network error)`
    );
  }
}

async function readJson(providerLabel, res) {
  try {
    return await res.json();
  } catch {
    throw makeError(
      'provider_bad_response',
      `${providerLabel} returned a response that was not valid JSON`
    );
  }
}

function baseUrl(env) {
  return String((env && env.DOOR1_PUBLIC_BASE_URL) || '').replace(/\/+$/, '');
}

function redirectUri(env, name) {
  return `${baseUrl(env)}/cloud/callback/${name}`;
}

function splitScopes(scope, fallback) {
  if (typeof scope === 'string' && scope.trim()) return scope.trim().split(/\s+/);
  if (Array.isArray(scope) && scope.length) return scope.slice();
  return fallback.slice();
}

const MIME_BY_EXT = {
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
};

function mimeForName(name) {
  return MIME_BY_EXT[path.extname(name || '').toLowerCase()] || 'application/octet-stream';
}

// ----------------------------------------------------------------
// Google Drive
// ----------------------------------------------------------------

function createGoogleProvider(env) {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID || '';
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET || '';
  const configured = Boolean(clientId && clientSecret && baseUrl(env));
  const label = 'Google Drive';

  async function tokenRequest(params) {
    const res = await doFetch(label, 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    if (!res.ok) throw httpError(label, res.status);
    return readJson(label, res);
  }

  async function apiGet(accessToken, url) {
    const res = await doFetch(label, url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw httpError(label, res.status);
    return readJson(label, res);
  }

  const provider = {
    name: 'google',
    label,
    configured,

    authUrl(state) {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri(env, 'google'),
        response_type: 'code',
        scope: READONLY_SCOPES.google.join(' '),
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: 'false',
        state: state || '',
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    },

    async exchangeCode(code) {
      const data = await tokenRequest({
        code: code || '',
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri(env, 'google'),
        grant_type: 'authorization_code',
      });
      if (!data.access_token) {
        throw makeError('provider_bad_response', 'Google token exchange returned no access token');
      }
      if (!data.refresh_token) {
        throw makeError(
          'provider_no_refresh_token',
          'Google token exchange returned no refresh token; offline access was not granted'
        );
      }
      let accountLabel = '';
      try {
        const about = await apiGet(
          data.access_token,
          'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)'
        );
        const user = (about && about.user) || {};
        accountLabel = user.emailAddress || user.displayName || '';
      } catch {
        accountLabel = '';
      }
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || null,
        expiresIn: data.expires_in != null ? Number(data.expires_in) : null,
        accountLabel,
        scopes: splitScopes(data.scope, READONLY_SCOPES.google),
      };
    },

    async refresh(refreshToken) {
      const data = await tokenRequest({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken || '',
        grant_type: 'refresh_token',
      });
      if (!data.access_token) {
        throw makeError('provider_bad_response', 'Google token refresh returned no access token');
      }
      return {
        accessToken: data.access_token,
        expiresIn: data.expires_in != null ? Number(data.expires_in) : null,
      };
    },

    async revoke(accessToken) {
      try {
        await fetch(
          `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(accessToken || '')}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          }
        );
      } catch {
        // Best-effort only: never throws.
      }
    },

    async listFolder(accessToken, folderId) {
      const parent = folderId || 'root';
      const escaped = String(parent).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const folders = [];
      const files = [];
      let pageToken = null;
      do {
        const params = new URLSearchParams({
          q: `'${escaped}' in parents and trashed=false`,
          fields: 'nextPageToken,files(id,name,mimeType,size)',
          pageSize: '200',
        });
        if (pageToken) params.set('pageToken', pageToken);
        const data = await apiGet(
          accessToken,
          `https://www.googleapis.com/drive/v3/files?${params.toString()}`
        );
        for (const entry of data.files || []) {
          if (entry.mimeType === GOOGLE_FOLDER_MIME) {
            folders.push({ id: entry.id, name: entry.name });
          } else {
            const file = {
              id: entry.id,
              name: entry.name,
              size: entry.size != null ? Number(entry.size) : null,
              mimeType: entry.mimeType || null,
            };
            if (
              typeof entry.mimeType === 'string' &&
              entry.mimeType.startsWith(GOOGLE_NATIVE_PREFIX)
            ) {
              file.googleNative = true;
            }
            files.push(file);
          }
        }
        pageToken = data.nextPageToken || null;
      } while (pageToken);
      return { folders, files, cursor: null, more: false };
    },

    async listRecursive(accessToken, folderId) {
      const out = [];
      async function walk(currentFolderId, prefix) {
        const listing = await provider.listFolder(accessToken, currentFolderId);
        for (const file of listing.files) {
          const entry = {
            id: file.id,
            path: prefix ? `${prefix}/${file.name}` : file.name,
            name: file.name,
            size: file.size != null ? file.size : null,
            mimeType: file.mimeType || null,
          };
          if (file.googleNative) entry.googleNative = true;
          out.push(entry);
        }
        for (const folder of listing.folders) {
          await walk(folder.id, prefix ? `${prefix}/${folder.name}` : folder.name);
        }
      }
      await walk(folderId || null, '');
      return out;
    },

    async openDownload(accessToken, fileId) {
      const meta = await apiGet(
        accessToken,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=name,size,mimeType`
      );
      const res = await doFetch(
        label,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!res.ok) throw httpError(label, res.status);
      if (!res.body) {
        throw makeError('provider_bad_response', 'Google download returned no response body');
      }
      return {
        stream: Readable.fromWeb(res.body),
        size: meta.size != null ? Number(meta.size) : null,
        name: meta.name || '',
        mimeType: meta.mimeType || null,
      };
    },
  };

  return provider;
}

// ----------------------------------------------------------------
// Dropbox
// ----------------------------------------------------------------

function createDropboxProvider(env) {
  const appKey = env.DROPBOX_APP_KEY || '';
  const appSecret = env.DROPBOX_APP_SECRET || '';
  const configured = Boolean(appKey && appSecret && baseUrl(env));
  const label = 'Dropbox';

  function basicAuthHeader() {
    return `Basic ${Buffer.from(`${appKey}:${appSecret}`, 'utf8').toString('base64')}`;
  }

  async function tokenRequest(params) {
    const res = await doFetch(label, 'https://api.dropboxapi.com/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: basicAuthHeader(),
      },
      body: new URLSearchParams(params).toString(),
    });
    if (!res.ok) throw httpError(label, res.status);
    return readJson(label, res);
  }

  async function rpc(accessToken, url, body) {
    const res = await doFetch(label, url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? 'null' : JSON.stringify(body),
    });
    if (!res.ok) throw httpError(label, res.status);
    return readJson(label, res);
  }

  // One list_folder pass (initial call + continue loop), fully paginated.
  async function listAll(accessToken, folderId, recursive) {
    const folderPath = !folderId || folderId === '/' ? '' : folderId;
    let data = await rpc(accessToken, 'https://api.dropboxapi.com/2/files/list_folder', {
      path: folderPath,
      recursive: Boolean(recursive),
      limit: 200,
    });
    const entries = Array.isArray(data.entries) ? data.entries.slice() : [];
    while (data.has_more) {
      data = await rpc(accessToken, 'https://api.dropboxapi.com/2/files/list_folder/continue', {
        cursor: data.cursor,
      });
      if (Array.isArray(data.entries)) entries.push(...data.entries);
    }
    return entries;
  }

  const provider = {
    name: 'dropbox',
    label,
    configured,

    authUrl(state) {
      const params = new URLSearchParams({
        client_id: appKey,
        response_type: 'code',
        redirect_uri: redirectUri(env, 'dropbox'),
        token_access_type: 'offline',
        scope: READONLY_SCOPES.dropbox.join(' '),
        state: state || '',
      });
      return `https://www.dropbox.com/oauth2/authorize?${params.toString()}`;
    },

    async exchangeCode(code) {
      const data = await tokenRequest({
        code: code || '',
        grant_type: 'authorization_code',
        redirect_uri: redirectUri(env, 'dropbox'),
      });
      if (!data.access_token) {
        throw makeError('provider_bad_response', 'Dropbox token exchange returned no access token');
      }
      let accountLabel = '';
      try {
        const account = await rpc(
          data.access_token,
          'https://api.dropboxapi.com/2/users/get_current_account',
          undefined
        );
        accountLabel =
          account.email ||
          (account.name && (account.name.display_name || account.name.given_name)) ||
          '';
      } catch {
        accountLabel = '';
      }
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || null,
        expiresIn: data.expires_in != null ? Number(data.expires_in) : null,
        accountLabel,
        scopes: splitScopes(data.scope, READONLY_SCOPES.dropbox),
      };
    },

    async refresh(refreshToken) {
      const data = await tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: refreshToken || '',
      });
      if (!data.access_token) {
        throw makeError('provider_bad_response', 'Dropbox token refresh returned no access token');
      }
      return {
        accessToken: data.access_token,
        expiresIn: data.expires_in != null ? Number(data.expires_in) : null,
      };
    },

    async revoke(accessToken) {
      try {
        await fetch('https://api.dropboxapi.com/2/auth/token/revoke', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken || ''}`,
            'Content-Type': 'application/json',
          },
          body: 'null',
        });
      } catch {
        // Best-effort only: never throws.
      }
    },

    async listFolder(accessToken, folderId) {
      const entries = await listAll(accessToken, folderId, false);
      const folders = [];
      const files = [];
      for (const entry of entries) {
        if (entry['.tag'] === 'folder') {
          folders.push({ id: entry.id, name: entry.name });
        } else if (entry['.tag'] === 'file') {
          files.push({
            id: entry.id,
            name: entry.name,
            size: entry.size != null ? Number(entry.size) : null,
            mimeType: null,
          });
        }
      }
      return { folders, files, cursor: null, more: false };
    },

    async listRecursive(accessToken, folderId) {
      const entries = await listAll(accessToken, folderId, true);
      const isPathId = typeof folderId === 'string' && folderId.startsWith('/');
      const prefix = isPathId ? folderId.replace(/\/+$/, '') : '';
      const out = [];
      for (const entry of entries) {
        if (entry['.tag'] !== 'file') continue;
        const display = entry.path_display || entry.path_lower || '';
        let rel;
        if (prefix && display.toLowerCase().startsWith(prefix.toLowerCase() + '/')) {
          rel = display.slice(prefix.length + 1);
        } else if (!folderId || folderId === '/') {
          rel = display.replace(/^\/+/, '');
        } else if (isPathId) {
          rel = display.replace(/^\/+/, '');
        } else {
          // folderId is an 'id:...' value: its on-disk path is not
          // derivable here, so report the full path without the
          // leading slash rather than guessing a trimmed prefix.
          rel = display.replace(/^\/+/, '');
        }
        out.push({
          id: entry.id,
          path: rel,
          name: entry.name,
          size: entry.size != null ? Number(entry.size) : null,
          mimeType: null,
        });
      }
      return out;
    },

    async openDownload(accessToken, fileId) {
      const res = await doFetch(label, 'https://content.dropboxapi.com/2/files/download', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Dropbox-API-Arg': JSON.stringify({ path: fileId }),
        },
      });
      if (!res.ok) throw httpError(label, res.status);
      if (!res.body) {
        throw makeError('provider_bad_response', 'Dropbox download returned no response body');
      }
      let name = '';
      let size = null;
      const resultHeader = res.headers.get('dropbox-api-result');
      if (resultHeader) {
        try {
          const meta = JSON.parse(resultHeader);
          name = meta.name || '';
          size = meta.size != null ? Number(meta.size) : null;
        } catch {
          // Header metadata is best-effort; the stream is what matters.
        }
      }
      return {
        stream: Readable.fromWeb(res.body),
        size,
        name,
        mimeType: name ? mimeForName(name) : null,
      };
    },
  };

  return provider;
}

// ----------------------------------------------------------------
// Mock (tests only)
// ----------------------------------------------------------------

function createMockProvider(env) {
  const root = env.DOOR1_MOCK_ROOT ? path.resolve(env.DOOR1_MOCK_ROOT) : '';
  const configured = env.DOOR1_TEST_MODE === '1' && Boolean(env.DOOR1_MOCK_ROOT);
  const label = 'Test cloud (mock)';

  // folder/file ids are relative paths; '/' is the root. Resolve an
  // id to an absolute path and refuse anything escaping the root.
  function resolveId(id) {
    const rel = !id || id === '/' ? '' : String(id).replace(/^\/+/, '');
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      throw makeError('provider_invalid_path', 'Mock cloud path is outside the mock root');
    }
    return abs;
  }

  function idFor(abs) {
    const rel = path.relative(root, abs);
    return rel ? '/' + rel.split(path.sep).join('/') : '/';
  }

  function slowMs() {
    const n = Number(env.DOOR1_MOCK_SLOW_MS || 0);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  const provider = {
    name: 'mock',
    label,
    configured,

    authUrl(state) {
      return '/cloud/mock-grant?state=' + encodeURIComponent(state || '');
    },

    async exchangeCode() {
      return {
        accessToken: 'mock-access',
        refreshToken: 'mock-refresh',
        expiresIn: 3600,
        accountLabel: 'Test Seller (mock cloud)',
        scopes: [],
      };
    },

    async refresh() {
      return { accessToken: 'mock-access', expiresIn: 3600 };
    },

    async revoke() {
      // No-op: never throws.
    },

    async listFolder(accessToken, folderId) {
      const abs = resolveId(folderId || '/');
      const dirents = await fs.promises.readdir(abs, { withFileTypes: true });
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      const folders = [];
      const files = [];
      for (const dirent of dirents) {
        const childAbs = path.join(abs, dirent.name);
        if (dirent.isDirectory()) {
          folders.push({ id: idFor(childAbs), name: dirent.name });
        } else if (dirent.isFile()) {
          const stat = await fs.promises.stat(childAbs);
          files.push({
            id: idFor(childAbs),
            name: dirent.name,
            size: stat.size,
            mimeType: mimeForName(dirent.name),
          });
        }
      }
      return { folders, files, cursor: null, more: false };
    },

    async listRecursive(accessToken, folderId) {
      const baseAbs = resolveId(folderId || '/');
      const out = [];
      async function walk(dirAbs) {
        const dirents = await fs.promises.readdir(dirAbs, { withFileTypes: true });
        dirents.sort((a, b) => a.name.localeCompare(b.name));
        for (const dirent of dirents) {
          const childAbs = path.join(dirAbs, dirent.name);
          if (dirent.isDirectory()) {
            await walk(childAbs);
          } else if (dirent.isFile()) {
            const stat = await fs.promises.stat(childAbs);
            out.push({
              id: idFor(childAbs),
              path: path.relative(baseAbs, childAbs).split(path.sep).join('/'),
              name: dirent.name,
              size: stat.size,
              mimeType: mimeForName(dirent.name),
            });
          }
        }
      }
      await walk(baseAbs);
      return out;
    },

    async openDownload(accessToken, fileId) {
      const abs = resolveId(fileId);
      const stat = await fs.promises.stat(abs);
      const name = path.basename(abs);
      let stream = fs.createReadStream(abs);
      const delay = slowMs();
      if (delay > 0) {
        const throttle = new Transform({
          transform(chunk, encoding, callback) {
            setTimeout(() => callback(null, chunk), delay);
          },
        });
        stream = stream.pipe(throttle);
      }
      return {
        stream,
        size: stat.size,
        name,
        mimeType: mimeForName(name),
      };
    },
  };

  return provider;
}

// ----------------------------------------------------------------
// Registry
// ----------------------------------------------------------------

const FACTORIES = {
  google: createGoogleProvider,
  dropbox: createDropboxProvider,
  mock: createMockProvider,
};

const PROVIDER_ORDER = ['google', 'dropbox', 'mock'];

function getProvider(name, env) {
  const factory = FACTORIES[name];
  if (!factory) return null;
  return factory(env || process.env);
}

function listProviders(env) {
  const effectiveEnv = env || process.env;
  return PROVIDER_ORDER.map((name) => {
    const provider = FACTORIES[name](effectiveEnv);
    return { name: provider.name, label: provider.label, configured: provider.configured };
  });
}

module.exports = { getProvider, listProviders, READONLY_SCOPES };
