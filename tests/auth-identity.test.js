import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');
let authIdentitySource = '';

function createCookieDocument() {
  const jar = new Map();

  return {
    get cookie() {
      return Array.from(jar.entries())
        .map(([key, value]) => `${key}=${value}`)
        .join('; ');
    },
    set cookie(value) {
      const [pair, ...attributes] = String(value).split(';');
      const separator = pair.indexOf('=');
      if (separator === -1) return;
      const key = pair.slice(0, separator).trim();
      const val = pair.slice(separator + 1).trim();
      const shouldClear = attributes.some((attribute) =>
        attribute.trim().toLowerCase().startsWith('max-age=0')
      );
      if (shouldClear) {
        jar.delete(key);
        return;
      }
      jar.set(key, val);
    },
  };
}

function createStorage() {
  const data = new Map();
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
  };
}

function loadAuthIdentity({
  hostname = 'portal.3dvr.tech',
  documentObj,
  localStorage,
  sessionStorage,
  locationObj,
  caches,
  navigator,
} = {}) {
  const documentRef = documentObj || createCookieDocument();
  const storageRef = localStorage || createStorage();
  const sandbox = {
    window: {
      document: documentRef,
      location: locationObj || { hostname },
      localStorage: storageRef,
      sessionStorage: sessionStorage || createStorage(),
      caches,
      navigator,
    },
  };
  vm.runInNewContext(authIdentitySource, sandbox, { filename: 'auth-identity.js' });
  return {
    api: sandbox.window.AuthIdentity,
    document: documentRef,
    localStorage: storageRef,
  };
}

function createCacheApi(keys = []) {
  const cacheKeys = new Set(keys);
  const deleted = [];
  return {
    deleted,
    async keys() {
      return Array.from(cacheKeys);
    },
    async delete(key) {
      deleted.push(key);
      return cacheKeys.delete(key);
    },
  };
}

describe('auth identity helper', () => {
  before(async () => {
    authIdentitySource = await readFile(resolve(projectRoot, 'auth-identity.js'), 'utf8');
  });

  it('writes and reads shared identity cookies', () => {
    const { api } = loadAuthIdentity();

    const wrote = api.writeSharedIdentity({
      signedIn: true,
      alias: 'agent@3dvr',
      username: 'Agent',
    });

    assert.equal(wrote, true);
    const identity = api.readSharedIdentity();
    assert.ok(identity);
    assert.equal(identity.alias, 'agent@3dvr');
    assert.equal(identity.username, 'Agent');
    assert.equal(identity.signedIn, true);
    assert.equal(Number.isFinite(identity.updatedAt), true);
  });

  it('syncs local storage from shared identity cookies and preserves signed-in state when credentials exist', () => {
    const { api, localStorage } = loadAuthIdentity();
    localStorage.setItem('password', 'secret');
    localStorage.setItem('guest', 'true');
    localStorage.setItem('guestId', 'guest_abc');
    localStorage.setItem('guestDisplayName', 'Guest');

    api.writeSharedIdentity({
      signedIn: true,
      alias: 'pilot@3dvr',
      username: 'Pilot',
    });

    const changed = api.syncStorageFromSharedIdentity(localStorage);
    assert.equal(changed, true);
    assert.equal(localStorage.getItem('signedIn'), 'true');
    assert.equal(localStorage.getItem('alias'), 'pilot@3dvr');
    assert.equal(localStorage.getItem('username'), 'Pilot');
    assert.equal(localStorage.getItem('guest'), null);
    assert.equal(localStorage.getItem('guestId'), null);
    assert.equal(localStorage.getItem('guestDisplayName'), null);
  });

  it('syncs shared identity hints without forcing signed-in mode when no password is stored', () => {
    const { api, localStorage } = loadAuthIdentity();
    localStorage.setItem('signedIn', 'true');

    api.writeSharedIdentity({
      signedIn: true,
      alias: 'pilot@3dvr',
      username: 'Pilot',
    });

    const changed = api.syncStorageFromSharedIdentity(localStorage);
    assert.equal(changed, true);
    assert.equal(localStorage.getItem('signedIn'), null);
    assert.equal(localStorage.getItem('alias'), 'pilot@3dvr');
    assert.equal(localStorage.getItem('username'), 'Pilot');
  });

  it('preserves signed-in mode for OAuth identities without a stored password', () => {
    const { api, localStorage } = loadAuthIdentity();
    localStorage.setItem('signedIn', 'true');
    localStorage.setItem('alias', 'oauth@3dvr');
    localStorage.setItem('authMethod', 'oauth');
    localStorage.setItem('oauthAccountId', 'google-123');

    api.writeSharedIdentity({
      signedIn: true,
      alias: 'oauth@3dvr',
      username: 'OAuth User',
      authMethod: 'oauth',
      authProvider: 'google',
      verifiedEmail: 'oauth@example.com',
    });

    const changed = api.syncStorageFromSharedIdentity(localStorage);
    assert.equal(changed, true);
    assert.equal(localStorage.getItem('signedIn'), 'true');
    assert.equal(localStorage.getItem('authMethod'), 'oauth');
    assert.equal(localStorage.getItem('authProvider'), 'google');
    assert.equal(localStorage.getItem('verifiedEmail'), 'oauth@example.com');
  });

  it('downgrades stale SEA identity cookies without a stored password', () => {
    const { api, localStorage } = loadAuthIdentity();

    api.writeSharedIdentity({
      signedIn: true,
      alias: 'sea@3dvr',
      username: 'SEA User',
      authMethod: 'sea',
      authProvider: 'gun',
    });

    const changed = api.syncStorageFromSharedIdentity(localStorage);
    assert.equal(changed, true);
    assert.equal(localStorage.getItem('signedIn'), null);
    assert.equal(localStorage.getItem('alias'), 'sea@3dvr');
    assert.equal(localStorage.getItem('authMethod'), null);
    assert.equal(localStorage.getItem('authProvider'), null);
    assert.equal(api.readSharedIdentity(), null);
  });

  it('does not let a stale OAuth cookie create a signed-in session by itself', () => {
    const { api, localStorage } = loadAuthIdentity();

    api.writeSharedIdentity({
      signedIn: true,
      alias: 'oauth@3dvr',
      username: 'OAuth User',
      authMethod: 'oauth',
      authProvider: 'google',
      verifiedEmail: 'oauth@example.com',
    });

    const changed = api.syncStorageFromSharedIdentity(localStorage);
    assert.equal(changed, true);
    assert.equal(localStorage.getItem('signedIn'), null);
    assert.equal(localStorage.getItem('alias'), 'oauth@3dvr');
    assert.equal(localStorage.getItem('authMethod'), null);
    assert.equal(localStorage.getItem('authProvider'), null);
    assert.equal(localStorage.getItem('verifiedEmail'), null);
    assert.equal(api.readSharedIdentity(), null);
  });

  it('clears shared identity cookies', () => {
    const { api } = loadAuthIdentity();

    api.writeSharedIdentity({
      signedIn: true,
      alias: 'clear@3dvr',
      username: 'Clear',
    });
    assert.ok(api.readSharedIdentity());

    const cleared = api.clearSharedIdentity();
    assert.equal(cleared, true);
    assert.equal(api.readSharedIdentity(), null);
  });

  it('refreshes stale portal auth caches without clearing identity storage', async () => {
    const localStorage = createStorage();
    const sessionStorage = createStorage();
    const cacheApi = createCacheApi([
      '3dvr-html-v17',
      '3dvr-static-v17',
      'contacts-static-v4',
      'calendar-html-v2',
    ]);
    const waitingMessages = [];
    let unregisterCount = 0;
    let reloadCount = 0;
    const registration = {
      scope: 'https://portal.3dvr.tech/',
      waiting: {
        postMessage(message) {
          waitingMessages.push(message);
        },
      },
      async unregister() {
        unregisterCount += 1;
        return true;
      },
    };

    localStorage.setItem('signedIn', 'true');
    localStorage.setItem('alias', 'pilot@3dvr');
    localStorage.setItem('username', 'Pilot');
    localStorage.setItem('password', 'secret');
    localStorage.setItem('3dvr-auth-cache-recovery-version', '2026-06-30-auth-cache-v2');

    const { api } = loadAuthIdentity({
      localStorage,
      sessionStorage,
      caches: cacheApi,
      navigator: {
        serviceWorker: {
          async getRegistrations() {
            return [
              registration,
              {
                scope: 'https://other.example/',
                async unregister() {
                  throw new Error('wrong registration');
                },
              },
            ];
          },
        },
      },
      locationObj: {
        hostname: 'portal.3dvr.tech',
        origin: 'https://portal.3dvr.tech',
        pathname: '/profile.html',
        reload() {
          reloadCount += 1;
        },
      },
    });

    localStorage.removeItem('3dvr-auth-cache-recovery-version');
    const changed = await api.refreshPortalAuthCache({ storage: localStorage, reload: true });

    assert.equal(changed, true);
    assert.deepEqual(cacheApi.deleted.sort(), [
      '3dvr-html-v17',
      '3dvr-static-v17',
      'calendar-html-v2',
      'contacts-static-v4',
    ]);
    assert.equal(unregisterCount, 1);
    assert.equal(waitingMessages.length, 1);
    assert.equal(waitingMessages[0].type, 'SKIP_WAITING');
    assert.equal(reloadCount, 1);
    assert.equal(localStorage.getItem('3dvr-auth-cache-recovery-version'), '2026-06-30-auth-cache-v2');
    assert.equal(localStorage.getItem('signedIn'), 'true');
    assert.equal(localStorage.getItem('alias'), 'pilot@3dvr');
    assert.equal(localStorage.getItem('password'), 'secret');
  });

  function loadAuthIdentityForReload() {
    const localStorage = createStorage();
    const sessionStorage = createStorage();
    const cacheApi = createCacheApi(['3dvr-html-v17']);
    let reloadCount = 0;
    // Pre-mark the recovery version so the load-time recovery stays quiet;
    // each test then re-arms it explicitly.
    localStorage.setItem('3dvr-auth-cache-recovery-version', '2026-06-30-auth-cache-v2');
    const { api } = loadAuthIdentity({
      localStorage,
      sessionStorage,
      caches: cacheApi,
      navigator: {
        serviceWorker: {
          async getRegistrations() {
            return [];
          },
        },
      },
      locationObj: {
        hostname: 'portal.3dvr.tech',
        origin: 'https://portal.3dvr.tech',
        pathname: '/profile.html',
        reload() {
          reloadCount += 1;
        },
      },
    });
    return { api, localStorage, sessionStorage, cacheApi, reloads: () => reloadCount };
  }

  it('defers the cache-recovery reload while an auth flow is active', async () => {
    const { api, localStorage, sessionStorage, cacheApi, reloads } = loadAuthIdentityForReload();

    localStorage.removeItem('3dvr-auth-cache-recovery-version');
    api.setAuthFlowActive(true);
    const changed = await api.refreshPortalAuthCache({ storage: localStorage, reload: true });

    // Caches are still refreshed and the recovery is marked done; only the
    // page reload is deferred, and the once-per-session reload token is
    // not burned, so a later visit can still pick up the fresh shell.
    assert.equal(changed, true);
    assert.deepEqual(cacheApi.deleted, ['3dvr-html-v17']);
    assert.equal(localStorage.getItem('3dvr-auth-cache-recovery-version'), '2026-06-30-auth-cache-v2');
    assert.equal(sessionStorage.getItem('3dvr-auth-cache-recovery-reload:2026-06-30-auth-cache-v2'), null);
    assert.equal(reloads(), 0);
  });

  it('reloads for cache recovery once the auth flow is no longer active', async () => {
    const { api, localStorage, reloads } = loadAuthIdentityForReload();

    localStorage.removeItem('3dvr-auth-cache-recovery-version');
    api.setAuthFlowActive(true);
    api.setAuthFlowActive(false);
    const changed = await api.refreshPortalAuthCache({ storage: localStorage, reload: true });

    assert.equal(changed, true);
    assert.equal(reloads(), 1);
  });

  it('suppresses the load-time recovery reload when interaction comes first', async () => {
    const localStorage = createStorage();
    const sessionStorage = createStorage();
    const listeners = new Map();
    let reloadCount = 0;
    const sandbox = {
      window: {
        document: createCookieDocument(),
        location: {
          hostname: 'portal.3dvr.tech',
          origin: 'https://portal.3dvr.tech',
          pathname: '/index.html',
          reload() {
            reloadCount += 1;
          },
        },
        localStorage,
        sessionStorage,
        caches: createCacheApi([]),
        navigator: {
          serviceWorker: {
            async getRegistrations() {
              return [];
            },
          },
        },
        addEventListener(type, handler) {
          listeners.set(type, handler);
        },
      },
    };
    // First visit: no recovery version stored, so the load-time recovery
    // runs. Its reload decision resolves asynchronously; a keystroke that
    // lands before then (the user is already typing credentials) must
    // suppress the reload.
    vm.runInNewContext(authIdentitySource, sandbox, { filename: 'auth-identity.js' });
    const keydown = listeners.get('keydown');
    assert.equal(typeof keydown, 'function');
    keydown({ type: 'keydown' });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reloadCount, 0);
    assert.equal(localStorage.getItem('3dvr-auth-cache-recovery-version'), '2026-06-30-auth-cache-v2');
  });

  it('still reloads an untouched auth-critical page once on load when caches are stale', async () => {
    const localStorage = createStorage();
    const sessionStorage = createStorage();
    let reloadCount = 0;
    const sandbox = {
      window: {
        document: createCookieDocument(),
        location: {
          hostname: 'portal.3dvr.tech',
          origin: 'https://portal.3dvr.tech',
          pathname: '/index.html',
          reload() {
            reloadCount += 1;
          },
        },
        localStorage,
        sessionStorage,
        caches: createCacheApi([]),
        navigator: {
          serviceWorker: {
            async getRegistrations() {
              return [];
            },
          },
        },
        addEventListener() {},
      },
    };
    vm.runInNewContext(authIdentitySource, sandbox, { filename: 'auth-identity.js' });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reloadCount, 1);
  });

  it('never auto-reloads the sign-in page on load, even when untouched', async () => {
    const localStorage = createStorage();
    const sessionStorage = createStorage();
    const cacheApi = createCacheApi(['3dvr-html-v17']);
    let reloadCount = 0;
    const sandbox = {
      window: {
        document: createCookieDocument(),
        location: {
          hostname: 'portal.3dvr.tech',
          origin: 'https://portal.3dvr.tech',
          pathname: '/sign-in.html',
          reload() {
            reloadCount += 1;
          },
        },
        localStorage,
        sessionStorage,
        caches: cacheApi,
        navigator: {
          serviceWorker: {
            async getRegistrations() {
              return [];
            },
          },
        },
        addEventListener() {},
      },
    };
    // First visit to the sign-in page with stale caches: the recovery must
    // still clear caches and mark itself done, but the reload it performs
    // on other auth-critical pages would destroy in-flight sign-in
    // attempts here, so it is skipped entirely on this page.
    vm.runInNewContext(authIdentitySource, sandbox, { filename: 'auth-identity.js' });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reloadCount, 0);
    assert.deepEqual(cacheApi.deleted, ['3dvr-html-v17']);
    assert.equal(localStorage.getItem('3dvr-auth-cache-recovery-version'), '2026-06-30-auth-cache-v2');
  });
});
