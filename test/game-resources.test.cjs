'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createGameResourceUpdater } = require('../lib/game-resources.cjs');
const { launchGame } = require('../lib/samp.cjs');

const endpoint = 'https://assets.example.test/samp037/manifest.json';
const manifestFor = (...files) => ({ schemaVersion: 1, files: files.map(({ body, ...entry }) => entry) });

function asset(name, value, body = Buffer.alloc(128, value)) {
  if (arguments.length < 3) {
    body.writeUInt32LE(name.endsWith('.dff') ? 0x10 : 0x16, 0);
    body.writeUInt32LE(body.length - 12, 4);
    body.writeUInt32LE(0x1803ffff, 8);
  }
  return { path: name, size: body.length, sha256: createHash('sha256').update(body).digest('hex'), body };
}

const model = asset('ped_test.dff', 1);
const texture = asset('ped_test.txd', 2);
const replacement = asset('ped_test.dff', 3);

async function setup(t) {
  const game = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-resource-test-')));
  t.after(() => fs.rm(game, { recursive: true, force: true, maxRetries: 3 }));
  const loader = path.join(game, 'modloader');
  await fs.mkdir(loader);
  await fs.writeFile(path.join(game, 'modloader.asi'), 'fixture');
  const active = path.join(loader, 'legacy-resources');
  const stage = path.join(game, '.legacy-resources-stage');
  const backup = path.join(game, '.legacy-resources-backup');
  return { game, loader, active, stage, backup };
}

function source(...initialFiles) {
  let files = initialFiles;
  const requests = [];
  return {
    requests,
    change(...nextFiles) { files = nextFiles; },
    async fetchResource(url, options) {
      requests.push(url);
      assert.equal(options.redirect, 'error');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.credentials, 'omit');
      assert.ok(options.signal instanceof AbortSignal);
      if (url === endpoint) return Response.json(manifestFor(...files));
      const file = files.find(({ path: name }) => url === new URL('files/' + name, endpoint).href);
      assert.ok(file, url);
      return new Response(file.body);
    },
  };
}

async function missing(filename) {
  await assert.rejects(fs.lstat(filename), { code: 'ENOENT' });
}

test('disabled resources perform no filesystem or network work and the packaged endpoint must be HTTPS', async () => {
  const updater = createGameResourceUpdater(null, { fetchResource: () => assert.fail('Unexpected request') });
  assert.equal(updater.enabled, false);
  assert.deepEqual(await updater.prepare('missing-folder'), { installed: false });
  for (const url of ['', 'http://example.test/manifest.json', 'https://user:pw@example.test/m.json',
    'https://example.test/m.json?token=x', 'https://example.test/m.json#other', 'https://example.test/']) {
    assert.throws(() => createGameResourceUpdater(url), /HTTPS/);
  }
});

test('installs verified assets with progress and skips asset requests on unchanged play', async (t) => {
  const { game, loader, active, stage, backup } = await setup(t);
  const personal = path.join(loader, 'personal.dff');
  await fs.writeFile(personal, 'my mod');
  const server = source(texture, model);
  const updater = createGameResourceUpdater(endpoint, server);
  const progress = [];
  assert.deepEqual(await updater.prepare(game, { onProgress: (event) => progress.push(event) }), { installed: true });
  assert.equal(progress[0].phase, 'resources-check');
  assert.deepEqual(progress[1], { phase: 'resources-download', percent: 0 });
  assert.deepEqual(progress.at(-2), { phase: 'resources-download', percent: 100 });
  assert.equal(progress.at(-1).phase, 'resources-install');
  assert.deepEqual(await fs.readFile(path.join(active, model.path)), model.body);
  assert.deepEqual(await fs.readFile(path.join(active, texture.path)), texture.body);
  assert.equal(await fs.readFile(personal, 'utf8'), 'my mod');
  server.requests.length = 0;
  assert.deepEqual(await updater.prepare(game), { installed: false });
  assert.deepEqual(server.requests, [endpoint]);
  await missing(stage);
  await missing(backup);
});

test('repairs only the changed file and an empty manifest retires managed assets', async (t) => {
  const { game, active, loader } = await setup(t);
  const server = source(model, texture);
  const updater = createGameResourceUpdater(endpoint, server);
  await updater.prepare(game);
  await fs.writeFile(path.join(active, model.path), replacement.body);
  server.requests.length = 0;
  await updater.prepare(game);
  assert.deepEqual(server.requests, [endpoint, new URL('files/' + model.path, endpoint).href]);
  assert.deepEqual(await fs.readFile(path.join(active, model.path)), model.body);
  server.change(replacement, texture);
  await updater.prepare(game);
  assert.deepEqual(await fs.readFile(path.join(active, model.path)), replacement.body);
  assert.deepEqual(await fs.readFile(path.join(active, texture.path)), texture.body);

  const other = path.join(loader, 'other-mod');
  await fs.mkdir(other);
  await fs.writeFile(path.join(other, model.path), model.body);
  server.change();
  server.requests.length = 0;
  assert.deepEqual(await updater.prepare(game), { installed: true });
  await missing(path.join(active, model.path));
  await missing(path.join(active, texture.path));
  assert.deepEqual(await fs.readFile(path.join(other, model.path)), model.body);
  assert.deepEqual(server.requests, [endpoint]);
  assert.deepEqual(await updater.prepare(game), { installed: false });
});

test('rejects unsafe paths, unexpected file URLs, invalid sizes and duplicate names before writing', async (t) => {
  const { game, active, stage } = await setup(t);
  const [entry] = manifestFor(model).files;
  const entries = ['../model.dff', 'more/model.dff', 'more\\model.dff', 'd:drive.dff', 'model.dff:stream',
    'con.dff', 'lpt1.txd', 'model.exe', 'modloader.asi', 'model.dll', 'model.zip', 'ped.dff\n', 'PED.DFF',
    'model..dff', 'ped%2fd.dff'].map((name) => [{ ...entry, path: name }]);
  entries.push([entry, entry], [{ ...entry, url: 'https://other.example.test/ped.dff' }],
    [{ ...entry, size: 0 }], [{ ...entry, size: 33 * 1024 * 1024 }], [{ ...entry, sha256: 'g'.repeat(64) }]);
  for (const files of entries) {
    const updater = createGameResourceUpdater(endpoint, {
      fetchResource: (url) => { assert.equal(url, endpoint); return Response.json({ schemaVersion: 1, files }); },
      beforeWrite: () => assert.fail('Unexpected write'),
    });
    await assert.rejects(updater.prepare(game), /manifiesto.*no es válido/i);
  }
  await missing(active);
  await missing(stage);
});

test('rejects redirects and oversized manifests, preserving the previous installation', async (t) => {
  const { game, active, stage } = await setup(t);
  await createGameResourceUpdater(endpoint, source(model)).prepare(game);
  for (const response of [() => Response.redirect('https://other.example.test/anything'),
    () => new Response(' '.repeat(256 * 1024 + 1))]) {
    const updater = createGameResourceUpdater(endpoint, { fetchResource: response });
    await assert.rejects(updater.prepare(game), /No se pudo leer el manifiesto/);
    assert.deepEqual(await fs.readFile(path.join(active, model.path)), model.body);
    await missing(stage);
  }
});

test('interrupted, mismatched, oversized and disguised executable payloads never replace assets', async (t) => {
  const { game, active, stage, backup } = await setup(t);
  await createGameResourceUpdater(endpoint, source(model, texture)).prepare(game);
  const disguised = asset(model.path, 0, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(126)]));
  const cut = () => new Response(replacement.body.subarray(0, -1));
  const corrupt = () => new Response(model.body);
  const tooLong = () => new Response(Buffer.concat([replacement.body, Buffer.from([0])]));
  const redirect = () => Response.redirect('https://other.example.test/anything');
  const brokenConnection = () => { throw new Error('disconnected'); };
  for (const [declared, respond] of [
    [replacement, cut], [replacement, corrupt], [replacement, tooLong], [replacement, redirect],
    [replacement, brokenConnection], [disguised, () => new Response(disguised.body)],
  ]) {
    const updater = createGameResourceUpdater(endpoint, {
      fetchResource: (url) => url === endpoint ? Response.json(manifestFor(declared, texture)) : respond(),
    });
    await assert.rejects(updater.prepare(game), /No se pudo descargar o verificar/);
    assert.deepEqual(await fs.readFile(path.join(active, model.path)), model.body);
    assert.deepEqual(await fs.readFile(path.join(active, texture.path)), texture.body);
    await missing(stage);
    await missing(backup);
  }
  assert.deepEqual(await createGameResourceUpdater(endpoint, source(replacement, texture)).prepare(game), { installed: true });
});

test('refuses unmanaged files even when they have an allowed name and rejects links', async (t) => {
  const { game, loader, active, stage } = await setup(t);
  const updater = createGameResourceUpdater(endpoint, source(model));
  const personal = path.join(active, model.path);
  await fs.mkdir(active);
  await fs.writeFile(personal, 'personal');
  await assert.rejects(updater.prepare(game), /archivos ajenos/);
  assert.equal(await fs.readFile(personal, 'utf8'), 'personal');
  await fs.unlink(personal);
  await fs.rmdir(active);
  await updater.prepare(game);
  const untracked = path.join(active, texture.path);
  await fs.writeFile(untracked, texture.body);
  await assert.rejects(updater.prepare(game), /archivos ajenos/);
  await fs.unlink(untracked);
  const external = path.join(game, 'external.dff');
  await fs.writeFile(external, model.body);
  await fs.unlink(personal);
  await fs.link(external, personal);
  await assert.rejects(updater.prepare(game), /no segura/);
  assert.deepEqual(await fs.readFile(external), model.body);

  const outside = path.join(game, 'relocated-mods');
  await fs.rename(loader, outside);
  await fs.symlink(outside, loader, 'junction');
  await assert.rejects(updater.prepare(game), /no segura/);
  await missing(stage);
});

test('a failed directory swap restores the previous package and leaves retry possible', async (t) => {
  const { game, active, stage, backup } = await setup(t);
  const server = source(model, texture);
  const updater = createGameResourceUpdater(endpoint, server);
  await updater.prepare(game);
  server.change(replacement, texture);
  const originalRename = fs.rename;
  const rename = t.mock.method(fs, 'rename', async (from, to) => {
    if (from === stage && to === active) throw new Error('simulated commit failure');
    return originalRename(from, to);
  });
  await assert.rejects(updater.prepare(game), /simulated commit failure/);
  assert.deepEqual(await fs.readFile(path.join(active, model.path)), model.body);
  assert.deepEqual(await fs.readFile(path.join(active, texture.path)), texture.body);
  await missing(stage);
  await missing(backup);
  rename.mock.restore();
  await updater.prepare(game);
  assert.deepEqual(await fs.readFile(path.join(active, model.path)), replacement.body);
});

test('recovers a package moved to backup immediately before an interruption, even when offline', async (t) => {
  const { game, active, stage, backup } = await setup(t);
  await createGameResourceUpdater(endpoint, source(model, texture)).prepare(game);
  await fs.cp(active, stage, { recursive: true });
  await fs.rename(active, backup);
  const offline = createGameResourceUpdater(endpoint, { fetchResource: () => { throw new Error('offline'); } });
  await assert.rejects(offline.prepare(game), /No se pudo leer el manifiesto/);
  assert.deepEqual(await fs.readFile(path.join(active, model.path)), model.body);
  await missing(backup);
  await missing(stage);
});

test('cleans a previous backup after a completed swap whose cleanup was interrupted', async (t) => {
  const { game, active, backup } = await setup(t);
  await createGameResourceUpdater(endpoint, source(model)).prepare(game);
  await fs.cp(active, backup, { recursive: true });
  const server = source(model);
  assert.deepEqual(await createGameResourceUpdater(endpoint, server).prepare(game), { installed: false });
  await missing(backup);
  assert.deepEqual(server.requests, [endpoint]);
});

test('checks Mod Loader and refuses concurrent preparations or a game started during download', async (t) => {
  const { game, active, stage } = await setup(t);
  const server = source(model);
  let writes = 0;
  const updater = createGameResourceUpdater(endpoint, {
    ...server,
    beforeWrite: () => {
      writes++;
      if (writes === 2) throw new Error('GTA abierto');
    },
  });
  await fs.unlink(path.join(game, 'modloader.asi'));
  await assert.rejects(updater.prepare(game), /Instala Mod Loader/);
  assert.deepEqual(server.requests, [endpoint]);
  await fs.writeFile(path.join(game, 'modloader.asi'), 'fixture');
  const preparation = updater.prepare(game);
  await assert.rejects(updater.prepare(game), /Ya se están preparando/);
  await assert.rejects(preparation, /GTA abierto/);
  await missing(active);
  await missing(stage);
});

test('SA-MP waits for both resource verification and the final launcher version check', async (t) => {
  const { game } = await setup(t);
  await Promise.all(['gta_sa.exe', 'samp.exe'].map((name) => fs.writeFile(path.join(game, name), 'fixture')));
  const settings = { gamePath: game, nickname: 'Player', serverHost: '127.0.0.1' };
  const order = [];
  await assert.rejects(launchGame(settings, {
    platform: 'win32',
    prepare: () => order.push('CEF'),
    prepareResources: async (directory) => {
      assert.equal(directory, game);
      order.push('resources');
      await createGameResourceUpdater(endpoint, { fetchResource: () => new Response('invalid') }).prepare(directory);
    },
    beforeLaunch: () => assert.fail('Ran the final launcher check despite resource failure'),
    execute: () => assert.fail('Wrote the registry despite resource failure'),
    start: () => assert.fail('Started SA-MP despite resource failure'),
  }), /manifiesto/);
  assert.deepEqual(order, ['CEF', 'resources']);
});
