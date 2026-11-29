'use strict';

const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const PACKAGE_NAME = 'legacy-resources';
const INVENTORY = '.legacy-inventory.json';
const MAX_MANIFEST = 256 * 1024;
const MAX_FILE = 32 * 1024 * 1024;
const MAX_TOTAL = 512 * 1024 * 1024;
const MAX_FILES = 1024;
const CHUNK = { dff: 0x10, txd: 0x16 };
const HEADER_SIZE = 12;

function validateManifest(value) {
  const invalid = () => new Error('El manifiesto de recursos de Legacy no es válido.');
  if (value?.schemaVersion !== 1 || !Array.isArray(value.files) || value.files.length > MAX_FILES) throw invalid();
  const names = new Set();
  let total = 0;
  const files = value.files.map((file) => {
    const name = file?.path;
    const match = typeof name === 'string' && /^([a-z0-9][a-z0-9_-]{0,63})\.(?:dff|txd)$/.exec(name);
    if (!match || match[0] !== name || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(match[1]) || names.has(name)) throw invalid();
    if (!Number.isSafeInteger(file.size) || file.size <= HEADER_SIZE || file.size > MAX_FILE ||
        typeof file.sha256 !== 'string' || file.sha256.length !== 64 || !/^[a-f0-9]+$/.test(file.sha256) ||
        Object.hasOwn(file, 'url')) throw invalid();
    names.add(name);
    total += file.size;
    return { path: name, size: file.size, sha256: file.sha256 };
  });
  if (total > MAX_TOTAL) throw invalid();
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { schemaVersion: 1, files };
}

function manifestEndpoint(value) {
  if (value == null) return null;
  const error = new Error('La dirección del manifiesto de recursos debe ser una URL HTTPS sin credenciales, consulta ni fragmento.');
  if (typeof value !== 'string' || !/^https:\/\//i.test(value) || /[\s\\?#]/.test(value)) throw error;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.pathname.endsWith('/')) throw error;
  return url;
}

async function fetchBody(fetchResource, url, timeout) {
  const response = await fetchResource(url.href, {
    redirect: 'error', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(timeout),
  });
  if (response.status === 200 && response.body && !response.redirected && (!response.url || response.url === url.href)) return response.body;
  await response.body?.cancel().catch(() => {});
  throw new Error('Respuesta inválida del servidor de recursos.');
}

async function fetchManifest(fetchResource, endpoint) {
  const buffers = [];
  let bytes = 0;
  let data;
  try {
    const body = await fetchBody(fetchResource, endpoint, 20_000);
    for await (const chunk of body) {
      bytes += chunk.length;
      if (bytes > MAX_MANIFEST) throw new Error('El manifiesto supera el tamaño permitido.');
      buffers.push(chunk);
    }
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers)));
  } catch (error) {
    throw new Error('No se pudo leer el manifiesto de recursos de Legacy. Comprueba la conexión y vuelve a pulsar Jugar.', { cause: error });
  }
  return validateManifest(data);
}

function localPathError(filename) {
  return new Error('Ruta de recursos no segura u ocupada por archivos ajenos: ' + filename + '.');
}

async function safeEntry(filename, directory = false) {
  let stat;
  try { stat = await fs.lstat(filename); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) throw localPathError(filename);
  const actual = await fs.realpath(filename);
  const normalize = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
  if (normalize(actual) !== normalize(filename)) throw localPathError(filename);
  return stat;
}

// The local inventory establishes ownership only. The HTTPS manifest determines integrity.
async function auditPackage(directory, knownInventory) {
  if (!await safeEntry(directory, true)) return null;
  const entries = await fs.readdir(directory);
  const marker = path.join(directory, INVENTORY);
  const stat = await safeEntry(marker);
  let inventory = knownInventory;
  if (!inventory) {
    if (!stat || stat.size > MAX_MANIFEST) throw localPathError(directory);
    try { inventory = validateManifest(JSON.parse(await fs.readFile(marker, 'utf8'))); }
    catch (error) { throw new Error('No se pudo verificar la propiedad de la carpeta ' + directory + '.', { cause: error }); }
  }
  const allowed = new Set([INVENTORY, ...inventory.files.map((file) => file.path)]);
  for (const name of entries) {
    if (!allowed.has(name)) throw localPathError(path.join(directory, name));
    await safeEntry(path.join(directory, name));
  }
  return { inventory, entries };
}

async function removePackage(directory, knownInventory) {
  const owned = await auditPackage(directory, knownInventory);
  if (!owned) return;
  for (const name of owned.entries) {
    if (name !== INVENTORY) await fs.unlink(path.join(directory, name));
  }
  if (owned.entries.includes(INVENTORY)) await fs.unlink(path.join(directory, INVENTORY));
  await fs.rmdir(directory);
}

function validHeader(header, file) {
  return header.readUInt32LE(0) === CHUNK[file.path.slice(-3)] &&
    header.readUInt32LE(4) === file.size - HEADER_SIZE;
}

async function matchesAsset(filename, asset) {
  const stat = await safeEntry(filename);
  if (stat?.size !== asset.size) return false;
  const handle = await fs.open(filename, 'r');
  try {
    const initial = await handle.stat();
    if (!initial.isFile() || initial.nlink !== 1 || initial.ino !== stat.ino || initial.size !== asset.size) return false;
    const header = Buffer.alloc(HEADER_SIZE);
    const { bytesRead } = await handle.read(header, 0, HEADER_SIZE, 0);
    if (bytesRead !== HEADER_SIZE || !validHeader(header, asset)) return false;
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ start: 0, end: asset.size - 1, autoClose: false })) hash.update(chunk);
    const after = await handle.stat();
    return after.size === initial.size && after.mtimeMs === initial.mtimeMs && after.ctimeMs === initial.ctimeMs &&
      hash.digest('hex') === asset.sha256;
  } finally { await handle.close(); }
}

async function downloadAsset(fetchResource, url, file, filename, reportBytes) {
  try {
    const body = await fetchBody(fetchResource, url, 120_000);
    try {
      if (!await safeEntry(path.dirname(filename), true)) throw localPathError(path.dirname(filename));
    } catch (error) {
      await body.cancel().catch(() => {});
      throw error;
    }
    const hash = createHash('sha256');
    const header = Buffer.alloc(HEADER_SIZE);
    let received = 0;
    const meter = new Transform({
      transform(chunk, _encoding, done) {
        if (received + chunk.length > file.size) return done(new Error('El archivo supera el tamaño esperado.'));
        if (received < HEADER_SIZE) chunk.copy(header, received, 0, Math.min(chunk.length, HEADER_SIZE - received));
        received += chunk.length;
        hash.update(chunk);
        reportBytes(chunk.length);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(body), meter, createWriteStream(filename, { flags: 'wx', flush: true }));
    if (received !== file.size || !validHeader(header, file) || hash.digest('hex') !== file.sha256) {
      throw new Error('Tamaño, formato RenderWare o SHA-256 incorrecto.');
    }
  } catch (error) {
    if (['ENOSPC', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
    throw new Error('No se pudo descargar o verificar ' + file.path + '. Vuelve a pulsar Jugar para reintentar.', { cause: error });
  }
}

async function recover({ loader, active, stage, previous }, beforeWrite) {
  await safeEntry(loader, true);
  const backup = await auditPackage(previous);
  if (backup) {
    const installed = await auditPackage(active);
    await beforeWrite();
    if (installed) await removePackage(previous);
    else {
      if (!await safeEntry(loader, true)) await fs.mkdir(loader);
      await fs.rename(previous, active);
    }
  }
  if (await safeEntry(stage, true)) {
    // An interruption can leave the directory empty before the inventory is written.
    const entries = await fs.readdir(stage);
    if (entries.length === 0) await fs.rmdir(stage);
    else await removePackage(stage);
  }
}

async function syncResources(gamePath, endpoint, fetchResource, beforeWrite, onProgress) {
  onProgress({ phase: 'resources-check' });
  const root = await fs.realpath(gamePath);
  const loader = path.join(root, 'modloader');
  const active = path.join(loader, PACKAGE_NAME);
  const previous = path.join(root, '.legacy-resources-backup');
  const stage = path.join(root, '.legacy-resources-stage');
  await recover({ loader, active, stage, previous }, beforeWrite);
  const manifest = await fetchManifest(fetchResource, endpoint);
  if (manifest.files.length && !(await fs.stat(path.join(root, 'modloader.asi')).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  }))?.isFile()) {
    throw new Error('Instala Mod Loader y su cargador ASI en la carpeta de GTA antes de usar los recursos de Legacy.');
  }
  const current = await auditPackage(active);
  if (!current && !manifest.files.length) return { installed: false };
  const reusable = new Set();
  if (current) {
    const available = new Set(current.entries);
    for (const file of manifest.files) {
      if (available.has(file.path) && await matchesAsset(path.join(active, file.path), file)) reusable.add(file.path);
    }
    if (reusable.size === manifest.files.length && JSON.stringify(current.inventory) === JSON.stringify(manifest)) {
      return { installed: false };
    }
  }

  await beforeWrite();
  const remaining = manifest.files.reduce((total, file) => total + (reusable.has(file.path) ? 0 : file.size), 0);
  let received = 0;
  let percent = -1;
  const reportBytes = (count) => {
    received += count;
    const next = Math.floor(received * 100 / remaining);
    if (next === percent) return;
    percent = next;
    onProgress({ phase: 'resources-download', percent });
  };

  await fs.mkdir(stage);
  let switched = false;
  try {
    await fs.writeFile(path.join(stage, INVENTORY), JSON.stringify(manifest), { flag: 'wx', flush: true });
    if (remaining) reportBytes(0);
    for (const file of manifest.files) {
      const destination = path.join(stage, file.path);
      if (reusable.has(file.path)) {
        if (!await safeEntry(stage, true)) throw localPathError(stage);
        await fs.copyFile(path.join(active, file.path), destination, fs.constants.COPYFILE_EXCL);
        if (!await matchesAsset(destination, file)) throw new Error('Un recurso local cambió durante la actualización. Vuelve a pulsar Jugar.');
      } else {
        await downloadAsset(fetchResource, new URL('files/' + file.path, endpoint), file, destination, reportBytes);
      }
    }

    onProgress({ phase: 'resources-install' });
    await beforeWrite();
    if (!await safeEntry(loader, true)) await fs.mkdir(loader);
    const live = await auditPackage(active);
    if (Boolean(live) !== Boolean(current) || (live && JSON.stringify(live.inventory) !== JSON.stringify(current.inventory)) ||
        await safeEntry(previous, true)) {
      throw new Error('La carpeta de recursos cambió durante la actualización. Vuelve a pulsar Jugar.');
    }
    const staged = await auditPackage(stage);
    if (staged?.entries.length !== manifest.files.length + 1 || JSON.stringify(staged.inventory) !== JSON.stringify(manifest)) {
      throw localPathError(stage);
    }
    if (live) await fs.rename(active, previous);
    try {
      // The complete, verified payload becomes visible to Mod Loader in one rename.
      await fs.rename(stage, active);
      switched = true;
    } catch (error) {
      if (live) {
        try { await fs.rename(previous, active); }
        catch (rollbackError) {
          throw new Error('No se pudo restaurar el paquete anterior. Se conserva en ' + previous + '. Cierra GTA y vuelve a pulsar Jugar.',
            { cause: new AggregateError([error, rollbackError]) });
        }
      }
      throw error;
    }
    if (live) await removePackage(previous);
    return { installed: true };
  } finally {
    if (!switched) await removePackage(stage, manifest).catch((error) => console.error('Resource staging cleanup failed:', error));
  }
}

function createGameResourceUpdater(manifestUrl, { fetchResource = globalThis.fetch, beforeWrite = async () => {} } = {}) {
  const endpoint = manifestEndpoint(manifestUrl);
  let pending = false;
  return {
    enabled: endpoint !== null,
    async prepare(gamePath, { onProgress = () => {} } = {}) {
      if (!endpoint) return { installed: false };
      if (pending) throw new Error('Ya se están preparando los recursos de Legacy.');
      pending = true;
      try {
        return await syncResources(gamePath, endpoint, fetchResource, beforeWrite, onProgress);
      } catch (error) {
        if (error.code === 'ENOSPC') throw new Error('Libera espacio en el disco de GTA y vuelve a pulsar Jugar.', { cause: error });
        if (['EACCES', 'EPERM', 'EBUSY'].includes(error.code)) {
          throw new Error('No se pudo preparar los recursos de Legacy. Cierra GTA y revisa los permisos de la carpeta del juego.', { cause: error });
        }
        throw error;
      } finally { pending = false; }
    },
  };
}

module.exports = { createGameResourceUpdater };
