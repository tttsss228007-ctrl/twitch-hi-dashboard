import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { FakeTwitch, testEnvVars } from './helpers';

test('built SPA is served with SPA fallback, correct cache headers and API 404 JSON', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thd-static-'));
  const webDist = path.join(dir, 'dist');
  fs.mkdirSync(path.join(webDist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(webDist, 'index.html'), '<!doctype html><div id="root">SPA</div>');
  fs.writeFileSync(path.join(webDist, 'assets', 'app-abc.js'), 'console.log("ok");');

  const fake = await FakeTwitch.start();
  const config = loadConfig({ ...testEnvVars(dir, fake), WEB_DIST: webDist });
  const built = await buildApp({ config });
  try {
    const root = await built.app.inject({ method: 'GET', url: '/' });
    assert.equal(root.statusCode, 200);
    assert.match(String(root.headers['content-type']), /text\/html/);
    assert.match(root.body, /SPA/);
    assert.equal(root.headers['cache-control'], 'no-cache');
    assert.equal(root.headers['x-frame-options'], 'DENY');
    assert.equal(root.headers['x-content-type-options'], 'nosniff');

    // Client-side route falls back to index.html
    const deep = await built.app.inject({ method: 'GET', url: '/settings?tab=twitch' });
    assert.equal(deep.statusCode, 200);
    assert.match(deep.body, /SPA/);
    assert.equal(deep.headers['cache-control'], 'no-cache');

    // Hashed assets are cached immutably
    const asset = await built.app.inject({ method: 'GET', url: '/assets/app-abc.js' });
    assert.equal(asset.statusCode, 200);
    assert.match(String(asset.headers['content-type']), /javascript/);
    assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');

    // Unknown API routes stay JSON 404
    const api404 = await built.app.inject({ method: 'GET', url: '/api/does-not-exist' });
    assert.equal(api404.statusCode, 404);
    assert.equal(api404.json().error, 'not_found');

    // Health endpoint
    const health = await built.app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(health.statusCode, 200);
    assert.equal(health.json().ok, true);
  } finally {
    await built.close();
    built.ctx.db.close();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
