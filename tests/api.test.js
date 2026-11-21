import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const directory = path.resolve('data', 'unit-tests', randomUUID());
process.env.DATA_DIR = directory;
const { createApp } = await import('../server/index.js');
let server;
let base;
before(async () => {
  const app = await createApp();
  server = await new Promise((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(directory, { recursive: true, force: true });
});

test('project JSON persists, lists, exports, and imports without a database', async () => {
  const created = await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Round-trip story' }) });
  assert.equal(created.status, 201);
  const project = await created.json();
  const saved = await fetch(`${base}/api/projects/${project.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...project, name: 'Saved story', settings: { originalVolume: 0.6 } }) });
  assert.equal(saved.status, 200);
  const loaded = await (await fetch(`${base}/api/projects/${project.id}`)).json();
  assert.equal(loaded.name, 'Saved story');
  assert.equal(loaded.settings.originalVolume, 0.6);
  const exported = await fetch(`${base}/api/projects/${project.id}/export`);
  assert.match(exported.headers.get('content-disposition'), /attachment/);
  const form = new FormData();
  form.append('file', new Blob([await exported.text()], { type: 'application/json' }), 'project.json');
  const imported = await fetch(`${base}/api/projects/import`, { method: 'POST', body: form });
  assert.equal(imported.status, 200);
  assert.equal((await imported.json()).id, project.id);
  const listing = await (await fetch(`${base}/api/projects`)).json();
  assert.equal(listing.projects.length, 1);
});

test('rendering an incomplete project reports all required inputs', async () => {
  const project = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  const response = await fetch(`${base}/api/projects/${project.id}/render`, { method: 'POST' });
  assert.equal(response.status, 400);
  const result = await response.json();
  assert.match(result.details.join(' '), /MP4.*SRT.*narration.*PNG/);
});

test('cross-site writes, invalid paths, and malformed project JSON are rejected', async () => {
  const crossSite = await fetch(`${base}/api/projects`, { method: 'POST', headers: { Origin: 'https://untrusted.example', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(crossSite.status, 403);
  assert.equal((await fetch(`${base}/api/projects/not-a-valid-id`)).status, 400);
  const form = new FormData();
  form.append('file', new Blob(['not-json']), 'bad.json');
  assert.equal((await fetch(`${base}/api/projects/import`, { method: 'POST', body: form })).status, 400);
});
