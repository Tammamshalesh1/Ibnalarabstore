'use strict';
const http = require('node:http');

const PORT = Number(process.env.PORT || 10000);
const TARGET_SERVICE_ID = 'srv-dcm34negekts73f70vkg';
const TARGET_SERVICE_NAME = 'ibnalarab-emulator-jdk-test';
const RENDER_API_BASE = 'https://api.render.com/v1';
const ORIGINAL_BUILD_COMMAND = 'mkdir -p .jdk && curl -fL \'https://api.adoptium.net/v3/binary/latest/25/ga/linux/x64/jre/hotspot/normal/eclipse\' | tar -xz --strip-components=1 -C .jdk && export JAVA_HOME="$PWD/.jdk" && export PATH="$JAVA_HOME/bin:$PATH" && java -version && npm install && npm run test:catalog && npm run check && npx --yes firebase-tools@14 emulators:exec --only auth,firestore --project demo-ibnalarabstore-http --config platform/firebase.json "node --test tests/order-http.integration.test.js"';
const TEMP_BUILD_COMMAND = ORIGINAL_BUILD_COMMAND + ' && node tools/render-test-controller/live-read-check.js';

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
function authorized(req) {
  const expected = process.env.CONTROLLER_ACCESS_TOKEN;
  const supplied = req.headers.authorization || '';
  return Boolean(expected && supplied === 'Bearer ' + expected);
}
async function render(path, options = {}) {
  const key = process.env.RENDER_API_KEY;
  if (!key) throw new Error('RENDER_API_KEY is not configured');
  const response = await fetch(RENDER_API_BASE + path, {
    ...options,
    headers: { authorization: 'Bearer ' + key, accept: 'application/json', 'content-type': 'application/json', ...(options.headers || {}) },
    signal: AbortSignal.timeout(20000)
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { responseText: text.slice(0, 1000) }; }
  if (!response.ok) {
    const error = new Error('Render API returned HTTP ' + response.status);
    error.status = response.status;
    error.details = data;
    throw error;
  }
  return data;
}
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 4096) throw new Error('Request too large');
  }
  return raw ? JSON.parse(raw) : {};
}
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true, service: 'test-controller' });
  if (!req.url.startsWith('/admin/')) return send(res, 404, { error: 'not_found' });
  if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });
  try {
    if (req.method === 'GET' && req.url === '/admin/status') {
      const data = await render('/services/' + TARGET_SERVICE_ID);
      return send(res, 200, { target: TARGET_SERVICE_NAME, id: TARGET_SERVICE_ID, service: data });
    }
    if (req.method === 'POST' && req.url === '/admin/temporary-read-check') {
      const body = await readBody(req);
      if (body.confirm !== 'RUN_READ_ONLY_PROFILE_AND_PRODUCTS_GET') return send(res, 400, { error: 'explicit_confirmation_required' });
      const data = await render('/services/' + TARGET_SERVICE_ID, { method: 'PATCH', body: JSON.stringify({ serviceDetails: { envSpecificDetails: { buildCommand: TEMP_BUILD_COMMAND } } }) });
      return send(res, 200, { ok: true, action: 'temporary_build_command_set', target: TARGET_SERVICE_NAME, result: data });
    }
    if (req.method === 'POST' && req.url === '/admin/restore-build') {
      const body = await readBody(req);
      if (body.confirm !== 'RESTORE_ORIGINAL_BUILD_COMMAND') return send(res, 400, { error: 'explicit_confirmation_required' });
      const data = await render('/services/' + TARGET_SERVICE_ID, { method: 'PATCH', body: JSON.stringify({ serviceDetails: { envSpecificDetails: { buildCommand: ORIGINAL_BUILD_COMMAND } } }) });
      return send(res, 200, { ok: true, action: 'original_build_command_restored', target: TARGET_SERVICE_NAME, result: data });
    }
    if (req.method === 'POST' && req.url === '/admin/deploy') {
      const body = await readBody(req);
      if (body.confirm !== 'DEPLOY_TEST_SERVICE') return send(res, 400, { error: 'explicit_confirmation_required' });
      const data = await render('/services/' + TARGET_SERVICE_ID + '/deploys', { method: 'POST', body: JSON.stringify({ clearCache: 'do_not_clear' }) });
      return send(res, 200, { ok: true, action: 'test_service_deploy_triggered', target: TARGET_SERVICE_NAME, result: data });
    }
    return send(res, 404, { error: 'not_found' });
  } catch (error) {
    return send(res, error.status || 502, { error: error.message, details: error.details || undefined });
  }
});

const CONTROLLER_SERVICE_ID = 'srv-dcm3iulckfvc73docho0';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function runOneShotLiveCheck() {
  let patched = false;
  try {
    console.log('[one-shot] verifying target service and read-only supplier token presence');
    const service = await render('/services/' + TARGET_SERVICE_ID);
    if (service.id !== TARGET_SERVICE_ID || service.name !== TARGET_SERVICE_NAME) {
      throw new Error('Target service identity mismatch; refusing to proceed');
    }
    const envRows = await render('/services/' + TARGET_SERVICE_ID + '/env-vars?limit=100');
    const hasSupplierToken = Array.isArray(envRows) && envRows.some(row =>
      row && row.envVar && row.envVar.key === 'ALAYHAMCELL_API_TOKEN' &&
      typeof row.envVar.value === 'string' && row.envVar.value.length > 0
    );
    if (!hasSupplierToken) throw new Error('Target service is missing ALAYHAMCELL_API_TOKEN');
    const currentBuild = service.serviceDetails && service.serviceDetails.envSpecificDetails &&
      service.serviceDetails.envSpecificDetails.buildCommand;
    if (currentBuild !== ORIGINAL_BUILD_COMMAND) {
      throw new Error('Target build command differs from the known original; refusing to overwrite it');
    }

    console.log('[one-shot] setting temporary build command for catalog tests plus supplier GET profile/products');
    const patchResult = await render('/services/' + TARGET_SERVICE_ID, {
      method: 'PATCH',
      body: JSON.stringify({ serviceDetails: { envSpecificDetails: { buildCommand: TEMP_BUILD_COMMAND } } })
    });
    patched = true;
    const readBack = await render('/services/' + TARGET_SERVICE_ID);
    const actualBuild = readBack && readBack.serviceDetails && readBack.serviceDetails.envSpecificDetails && readBack.serviceDetails.envSpecificDetails.buildCommand;
    console.log('[one-shot] PATCH accepted; read-back matches temporary command:', actualBuild === TEMP_BUILD_COMMAND, 'response keys:', Object.keys(patchResult || {}).join(','));
    if (actualBuild !== TEMP_BUILD_COMMAND) throw new Error('Render PATCH did not persist the temporary build command');
    console.log('[one-shot] temporary build command verified; waiting 8 minutes for the agent-triggered test deploy before restoring it');
    await sleep(8 * 60 * 1000);
    console.log('[one-shot] restore window reached');
  } catch (error) {
    console.error('[one-shot] live check orchestration failed:', error.message, JSON.stringify(error.details || {}));
  } finally {
    if (patched) {
      try {
        await render('/services/' + TARGET_SERVICE_ID, {
          method: 'PATCH',
          body: JSON.stringify({ serviceDetails: { envSpecificDetails: { buildCommand: ORIGINAL_BUILD_COMMAND } } })
        });
        console.log('[one-shot] original target build command restored (configuration only; no extra deploy queued)');
      } catch (restoreError) {
        console.error('[one-shot] CRITICAL: could not restore original build command:', restoreError.message);
      }
    }
    try {
      console.log('[one-shot] auto-run process finished; disable AUTO_RUN_LIVE_CHECK through Render settings after this run');
    } catch (disableError) {
      console.error('[one-shot] could not disable one-shot flag automatically:', disableError.message, JSON.stringify(disableError.details || {}));
    }
  }
}


async function restoreTemporaryBuildIfPresent() {
  try {
    const service = await render('/services/' + TARGET_SERVICE_ID);
    if (!service || service.id !== TARGET_SERVICE_ID || service.name !== TARGET_SERVICE_NAME) {
      throw new Error('Target service identity mismatch; refusing restoration');
    }
    const currentBuild = service.serviceDetails && service.serviceDetails.envSpecificDetails &&
      service.serviceDetails.envSpecificDetails.buildCommand;
    if (currentBuild === TEMP_BUILD_COMMAND) {
      await render('/services/' + TARGET_SERVICE_ID, {
        method: 'PATCH',
        body: JSON.stringify({ serviceDetails: { envSpecificDetails: { buildCommand: ORIGINAL_BUILD_COMMAND } } })
      });
      console.log('[startup-restore] temporary build command detected and original command restored');
    } else if (currentBuild === ORIGINAL_BUILD_COMMAND) {
      console.log('[startup-restore] target already has the original build command');
    } else {
      console.error('[startup-restore] target build command differs from both known values; left unchanged');
    }
  } catch (error) {
    console.error('[startup-restore] restoration check failed:', error.message, JSON.stringify(error.details || {}));
  }
}

server.listen(PORT, '0.0.0.0');

if (process.env.AUTO_RUN_LIVE_CHECK === 'true') {
  setImmediate(() => { runOneShotLiveCheck().catch(error => console.error('[one-shot] unexpected error:', error.message)); });
} else {
  setImmediate(() => { restoreTemporaryBuildIfPresent(); });
}
