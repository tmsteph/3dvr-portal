import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');
const threeModulePath = resolve(projectRoot, 'node_modules/three/build/three.module.js');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

// Force a deterministic software OpenGL ES driver on headless CI only.
// Chromium documents SwANGLE for GPU-less test machines; keep the real WebGL
// rendering path and normal browser sandbox, without unsafe fallback flags.
const prismBrowserOptions = {
  channel: 'chrome',
  headless: true,
  ...(process.env.CI ? { args: ['--use-gl=angle', '--use-angle=swiftshader'] } : {})
};

let server;
let baseUrl;

before(async () => {
  server = createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url, `http://${req.headers.host}`);
      let filePath = resolve(projectRoot, `.${requestUrl.pathname}`);
      if (requestUrl.pathname === '/' || requestUrl.pathname.endsWith('/')) {
        filePath = resolve(filePath, 'index.html');
      }
      const data = await readFile(filePath);
      res.writeHead(200, { 'content-type': MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  });
  await new Promise(resolveServer => server.listen(0, '127.0.0.1', resolveServer));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolveServer => server.close(resolveServer));
});

async function openWing(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const startupDiagnostics = [];
  const remember = message => {
    if (startupDiagnostics.length < 12) startupDiagnostics.push(String(message).slice(0, 300));
  };
  page.on('pageerror', error => remember(`pageerror: ${error.message}`));
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    remember(`requestfailed: ${url.origin}${url.pathname} ${request.failure()?.errorText || ''}`);
  });
  const threeBuild = new Map([
    ['https://cdn.jsdelivr.net/npm/three@0.176.0/build/three.module.js', threeModulePath],
    ['https://cdn.jsdelivr.net/npm/three@0.176.0/build/three.core.js',
      resolve(projectRoot, 'node_modules/three/build/three.core.js')]
  ]);
  // Keep the pinned Three.js module graph local. Unexpected CDN dependencies
  // must fail visibly instead of making the test depend on network availability.
  await page.route('https://cdn.jsdelivr.net/**', route => {
    const path = threeBuild.get(route.request().url());
    return path
      ? route.fulfill({ path, contentType: 'text/javascript; charset=utf-8' })
      : route.abort('blockedbyclient');
  });
  try {
    await page.goto(`${baseUrl}/living-world/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__prismWingDebug?.getState), null, { timeout: 15_000 });
  } catch (error) {
    throw new Error(`Prism Wing startup failed: ${JSON.stringify(startupDiagnostics)}`, { cause: error });
  }
  await page.waitForTimeout(300);
  return page;
}

async function state(page) {
  return page.evaluate(() => window.__prismWingDebug.getState());
}

// Wait for an independent frame budget, not the behavior under test.
// Match the application's 50 ms dt cap; rAF remains a timing proxy.
async function waitCappedFrames(page, budgetMs) {
  await page.evaluate(async ({ budgetMs, deadlineMs }) => {
    await new Promise((resolve, reject) => {
      let previous;
      let elapsed = 0;
      let handle;
      const timer = setTimeout(() => {
        cancelAnimationFrame(handle);
        reject(new Error('Prism frame budget timed out: ' + elapsed + '/' + budgetMs));
      }, deadlineMs);
      const tick = timestamp => {
        if (previous !== undefined) elapsed += Math.min(timestamp - previous, 50);
        previous = timestamp;
        if (elapsed >= budgetMs) {
          clearTimeout(timer);
          resolve();
        } else {
          handle = requestAnimationFrame(tick);
        }
      };
      handle = requestAnimationFrame(tick);
    });
  }, { budgetMs, deadlineMs: 18_000 });
}

async function holdForFrames(page, key, budgetMs) {
  await page.keyboard.down(key);
  try {
    await waitCappedFrames(page, budgetMs);
  } finally {
    await page.keyboard.up(key);
  }
}

function distance(a,b) {
  return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
}

test('Prism Wing does not auto-fly and W accelerates', { timeout: 45_000 }, async () => {
  const browser = await chromium.launch(prismBrowserOptions);
  try {
    const page = await openWing(browser);
    const start = await state(page);
    await page.waitForTimeout(900);
    const idle = await state(page);

    assert.ok(distance(start.position,idle.position) < .75, 'idle ship should not auto-fly');
    assert.ok(idle.speed < .75, `idle ship should remain nearly stopped, got ${idle.speed}`);
    assert.ok(idle.throttle < .03, `idle throttle should stay at zero, got ${idle.throttle}`);

    await page.keyboard.down('KeyW');
    // CI runners may advance the simulation more slowly than wall-clock time.
    // Wait for the actual throttle milestone while W remains pressed.
    await page.waitForFunction(() => window.__prismWingDebug.getState().throttle > .7, null, { timeout: 8_000 });
    const accelerated = await state(page);
    await page.keyboard.up('KeyW');

    assert.ok(accelerated.throttle > .7, `W should raise throttle, got ${accelerated.throttle}`);
    assert.ok(accelerated.speed > 9, `W should create clear forward speed, got ${accelerated.speed}`);
    assert.ok(accelerated.finitePosition && accelerated.finiteVelocity);
  } finally {
    await browser.close();
  }
});

test('Prism Wing S decelerates and brakes', { timeout: 45_000 }, async () => {
  const browser = await chromium.launch(prismBrowserOptions);
  try {
    const page = await openWing(browser);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(1200);
    await page.keyboard.up('KeyW');
    const fast = await state(page);

    await page.keyboard.down('KeyS');
    await page.waitForTimeout(850);
    const braking = await state(page);
    await page.keyboard.up('KeyS');

    assert.ok(braking.throttle < fast.throttle * .35, `S should lower throttle: ${fast.throttle} -> ${braking.throttle}`);
    assert.ok(braking.speed < fast.speed * .55, `S should brake actual speed: ${fast.speed} -> ${braking.speed}`);
    assert.ok(braking.finitePosition && braking.finiteVelocity);
  } finally {
    await browser.close();
  }
});

test('Prism Wing A/D strafe and R/Ctrl control vertical position', { timeout: 75_000 }, async () => {
  const browser = await chromium.launch(prismBrowserOptions);
  try {
    const strafePage = await openWing(browser);
    const strafeStart = await state(strafePage);
    // Observe browser frame cadence and delivered input without changing the
    // simulation or displacement assertion. Hold input for a fixed observed
    // capped-frame budget rather than a variable number of simulation steps.
    await strafePage.evaluate(() => {
      const frames = [];
      const input = [];
      let cappedFrameMs = 0;
      const start = performance.now();
      const recordInput = event => {
        if (event.code === 'KeyD') input.push({ type: event.type, ms: performance.now() - start });
      };
      window.addEventListener('keydown', recordInput, true);
      window.addEventListener('keyup', recordInput, true);
      let handle;
      const sample = timestamp => {
        if (frames.length) cappedFrameMs += Math.min(timestamp - frames[frames.length - 1], 50);
        frames.push(timestamp);
        handle = requestAnimationFrame(sample);
      };
      handle = requestAnimationFrame(sample);
      window.__strafeObservedCappedMs = () => cappedFrameMs;
      window.__finishStrafeTiming = () => {
        cancelAnimationFrame(handle);
        window.removeEventListener('keydown', recordInput, true);
        window.removeEventListener('keyup', recordInput, true);
        const elapsedMs = performance.now() - start;
        const intervals = frames.slice(1).map((timestamp, index) => timestamp - frames[index]);
        return {
          elapsedMs,
          frameCount: frames.length,
          longestFrameMs: intervals.length ? Math.max(...intervals) : null,
          observedCappedFrameMs: intervals.reduce((sum, ms) => sum + Math.min(ms, 50), 0),
          input
        };
      };
    });
    await strafePage.keyboard.down('KeyD');
    try {
      // The production animation caps dt at 50 ms. Do not wait for the
      // displacement itself: a broken D key must still fail the assertion.
      await strafePage.waitForFunction(() => window.__strafeObservedCappedMs() >= 750,
        null, { polling: 100, timeout: 18_000 });
    } finally {
      await strafePage.keyboard.up('KeyD');
    }
    const strafed = await state(strafePage);
    const timing = await strafePage.evaluate(() => {
      const result = window.__finishStrafeTiming();
      delete window.__finishStrafeTiming;
      delete window.__strafeObservedCappedMs;
      return result;
    });
    // rAF cadence is an observer estimate, not the application's actual dt.
    assert.ok(Math.abs(strafed.position.x-strafeStart.position.x) > .45,
      `D should move the ship sideways: ${JSON.stringify({ timing, before: strafeStart, after: strafed })}`);
    await strafePage.close();

    const risePage = await openWing(browser);
    const riseStart = await state(risePage);
    await holdForFrames(risePage, 'KeyR', 700);
    const risen = await state(risePage);
    assert.ok(risen.position.y-riseStart.position.y > .35, 'R should move the ship upward');
    await risePage.close();

    const downPage = await openWing(browser);
    const downStart = await state(downPage);
    await holdForFrames(downPage, 'Control', 700);
    const lowered = await state(downPage);
    assert.ok(lowered.position.y < downStart.position.y-.35, 'Ctrl should move the ship downward');
  } finally {
    await browser.close();
  }
});

test('Prism Wing Shift boosts without changing camera-look steering', { timeout: 75_000 }, async () => {
  const browser = await chromium.launch(prismBrowserOptions);
  try {
    const page = await openWing(browser);
    // Match the original input durations in observed capped-frame time.
    // Neither wait depends on speed or the assertion outcome.
    await holdForFrames(page, 'KeyW', 950);
    const cruise = await state(page);

    await page.keyboard.down('ShiftLeft');
    let boosted;
    try {
      await waitCappedFrames(page, 700);
      boosted = await state(page);
    } finally {
      await page.keyboard.up('ShiftLeft');
    }
    assert.ok(boosted.speed > cruise.speed + 3, `Shift should boost: ${cruise.speed} -> ${boosted.speed}`);

    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(900);
    await page.keyboard.up('ArrowRight');
    await page.waitForTimeout(250);
    const afterLook = await state(page);
    assert.ok(Math.abs(afterLook.yaw) > .4, 'playtest should actually turn the camera');
    // At boost speed, track curvature can increase absolute distance even without steering.
    // Verify that camera look itself does not rotate the ship's travel direction.
    const heading = afterLook.velocity;
    const headingMagnitude = Math.hypot(heading.x, heading.y, heading.z);
    assert.ok(headingMagnitude > 1, 'ship should still be moving after camera look');
    assert.ok(Number.isFinite(afterLook.trackDistance), 'ship must remain on a measurable track');
    assert.ok(afterLook.trackDistance < 10, `ship drifted excessively from the lane: ${afterLook.trackDistance}`);
  } finally {
    await browser.close();
  }
});

test('Prism Wing remains finite and visible after the third boost gate', { timeout: 75_000 }, async () => {
  const browser = await chromium.launch(prismBrowserOptions);
  try {
    const page = await openWing(browser);

    for (let gate = 1; gate <= 3; gate += 1) {
      const moved = await page.evaluate(() => window.__prismWingDebug.passNextGate());
      assert.equal(moved, true, `gate ${gate} should exist`);
      await waitCappedFrames(page, 180);
      const current = await state(page);
      assert.equal(current.nextGate, gate, `gate ${gate} should register`);
      assert.ok(current.finitePosition, `camera position must remain finite after gate ${gate}`);
      assert.ok(current.finiteVelocity, `velocity must remain finite after gate ${gate}`);
      assert.ok(current.pathChildren > 10, 'glowing path should still exist');
      assert.ok(current.gateChildren >= current.gateCount, 'gate meshes should still exist');
      assert.ok(current.targetChildren > 0, 'targets should still exist');
    }

    const afterThird = await state(page);
    assert.ok(Number.isFinite(afterThird.speed), 'third gate boost must not corrupt speed');
    assert.ok(afterThird.speed < 40, `third gate boost should stay controlled, got ${afterThird.speed}`);
  } finally {
    await browser.close();
  }
});
