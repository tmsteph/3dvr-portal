import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateStaticPath } from '../scripts/self-host-static-policy.mjs';

test('OpenShow public preview entry points and client modules remain accessible', () => {
  for (const pathname of [
    '/show-control/open-show/mvp/',
    '/show-control/open-show/mvp/index.html',
    '/show-control/open-show/mvp/vegas.html',
    '/show-control/open-show/mvp/hardware.html',
    '/show-control/open-show/mvp/src/app.mjs',
    '/show-control/open-show/src/engine/cueState.mjs',
  ]) {
    assert.equal(isPrivateStaticPath(pathname), false, pathname);
  }
});

test('OpenShow local backend and unlisted static paths stay private', () => {
  for (const pathname of [
    '/show-control/open-show/api/',
    '/show-control/open-show/data/',
    '/show-control/open-show/package.json',
    '/show-control/open-show/audio/qu16/bridge.py',
    '/show-control/open-show/mvp/other.html',
    '/show-control/open-show/mvp/src/internal.js',
    '/src/private.js',
    '/ops/private.json',
  ]) {
    assert.equal(isPrivateStaticPath(pathname), true, pathname);
  }
});
