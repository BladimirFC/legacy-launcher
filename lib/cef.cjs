'use strict';

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { downloadVerified } = require('./cef-download.cjs');
const { promisify } = require('node:util');

const cefVersion = '1.4.2';
const releaseUrl = `https://github.com/aurora-mp/omp-cef/releases/download/v${cefVersion}/`;
const release = {
  client: {
    name: `client-files-v${cefVersion}.zip`,
    size: 176363133,
    sha256: '3e8cbc01f6ee6dc821585790c6ac2940a6749c2d5d270066aa466117c129f4b1',
  },
  loader: {
    name: 'cef.asi',
    size: 105472,
    sha256: '3f1906db5c379094c7052ab8f069c106bf56a2229d976779215be4ab3e52e8e9',
  },
  core: {
    'client.dll': { size: 2805760, sha256: '411fd987f2dc3064ec9232e9ac7a473ad819d51b69404f75166463b0a3dbdeca' },
    'renderer.exe': { size: 621056, sha256: '2b698038e3e0d2f034f332d07062d2e91a4b1461708061ee943f575acd676f1d' },
  },
};
release.customClient = { size: 2805248, sha256: 'e15e1d61a3d22c67059892309f24265a10a7cdf638a1e8ffe0cefc6199c86198' };
release.libcef = '6d7c9108bdc05600bbfcedd83544746259c4cdfde997c4b41732ce6595faaf6a';
const bundledClient = path.join(__dirname, 'legacy-client.dll');
const cacheName = '.legacy-cef-download-cache';
const markerName = '.legacy-cef-package.json';
// Required files in the official client archive.
const runtimeFiles = [
  'client.dll', 'renderer.exe', 'libcef.dll', 'chrome_elf.dll',
  'd3dcompiler_47.dll', 'icudtl.dat',
  'resources.pak', 'chrome_100_percent.pak', 'chrome_200_percent.pak',
  'v8_context_snapshot.bin', 'locales/en-US.pak',
];

async function readEntry(filename) {
  try {
    const stat = await fs.lstat(filename);
    if (stat.isSymbolicLink()) throw new Error('La instalación de CEF contiene un enlace. Selecciona una carpeta del juego con archivos locales.');
    return stat;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function hasFile(stat) {
  return Boolean(stat?.isFile() && stat.size > 0);
}

async function inspectCef(directory) {
  const runtime = path.join(directory, 'cef');
  const [loader, runtimeDirectory] = await Promise.all([
    readEntry(path.join(directory, 'cef.asi')),
    readEntry(runtime),
  ]);
  if (!runtimeDirectory?.isDirectory()) return { loader, runtime: runtimeDirectory, complete: false };
  const locales = await readEntry(path.join(runtime, 'locales'));
  if (!locales?.isDirectory()) return { loader, runtime: runtimeDirectory, complete: false };
  const stats = await Promise.all(runtimeFiles.map((name) => readEntry(path.join(runtime, name))));
  return { loader, runtime: runtimeDirectory, complete: stats.every(hasFile), baseComplete: stats.every((stat, i) => runtimeFiles[i] === 'client.dll' || hasFile(stat)) };
}

async function fileHash(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function matchesAsset(filename, asset) {
  const stat = await readEntry(filename);
  return hasFile(stat) && stat.size === asset.size && await fileHash(filename) === asset.sha256;
}

async function matchesCore(directory, assets) {
  if (!await matchesAsset(path.join(directory, 'cef.asi'), assets.loader)) return false;
  for (const [name, asset] of Object.entries(assets.core)) {
    if (!await matchesAsset(path.join(directory, 'cef', name), asset)) return false;
  }
  return true;
}

async function matchesRuntimeBase(directory, assets) {
  const markerPath = path.join(directory, 'cef', markerName);
  const stat = await readEntry(markerPath);
  if (!hasFile(stat) || stat.size > 1024) return false;
  let marker;
  try { marker = JSON.parse(await fs.readFile(markerPath, 'utf8')); }
  catch { return false; }
  if (marker?.archive !== assets.client.sha256 ||
      !/^[a-f0-9]{64}$/.test(marker.libcef) ||
      (assets.libcef && marker.libcef !== assets.libcef)) return false;
  if (!await matchesAsset(path.join(directory, 'cef.asi'), assets.loader)) return false;
  for (const [name, asset] of Object.entries(assets.core)) {
    if (name !== 'client.dll' && !await matchesAsset(path.join(directory, 'cef', name), asset)) return false;
  }
  return await fileHash(path.join(directory, 'cef', 'libcef.dll')) === marker.libcef;
}

async function hasBundledClient(assets) {
  return Boolean(assets.customClient && hasFile(await readEntry(bundledClient)));
}

async function matchesPackage(directory, assets) {
  if (!await matchesRuntimeBase(directory, assets)) return false;
  const target = path.join(directory, 'cef', 'client.dll');
  if (assets.customClient && await matchesAsset(target, assets.customClient)) return true;
  if (await hasBundledClient(assets)) return false;
  return await matchesAsset(target, assets.core['client.dll']);
}

async function installCustomClient(directory, assets) {
  if (!await hasBundledClient(assets)) return null;
  if (!await matchesAsset(bundledClient, assets.customClient)) throw new Error('La DLL personalizada incluida no pasó la verificación.');
  const target = path.join(directory, 'cef', 'client.dll');
  if (await matchesAsset(target, assets.customClient)) return null;
  const backupPath = await fs.mkdtemp(path.join(directory, '.legacy-cef-client-respaldo-'));
  const saved = path.join(backupPath, 'client.dll');
  const staged = path.join(backupPath, 'new-client.dll');
  await fs.writeFile(staged, await fs.readFile(bundledClient), { flag: 'wx' });
  if (!await matchesAsset(staged, assets.customClient)) throw new Error('La copia de la DLL personalizada no pasó la verificación.');
  const existing = await readEntry(target);
  if (existing && !existing.isFile()) throw new Error('La ruta del cliente CEF no es un archivo.');
  const existed = Boolean(existing);
  if (existed) await fs.rename(target, saved);
  try {
    await fs.rename(staged, target);
    if (!await matchesAsset(target, assets.customClient)) throw new Error('La DLL instalada no pasó la verificación.');
  } catch (error) {
    await fs.rm(target, { force: true });
    if (existed) await fs.rename(saved, target);
    throw error;
  }
  return backupPath;
}

async function archiveCache(directory, asset) {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error('Invalid archive hash');
  const cache = path.join(directory, cacheName);
  await fs.mkdir(cache, { recursive: true });
  if (!(await readEntry(cache))?.isDirectory()) throw new Error('Invalid CEF download cache');
  return path.join(cache, asset.sha256 + '.part');
}

async function extractClient(archive, directory) {
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  try {
    await promisify(execFile)(tar, ['-xf', archive, '-C', directory], { windowsHide: true, timeout: 120000 });
  } catch (error) {
    throw new Error('Windows no pudo descomprimir CEF. Comprueba el espacio disponible y que Windows esté actualizado.', { cause: error });
  }
}

async function installFiles(gamePath, staged, current) {
  const names = ['cef', 'cef.asi'];
  const existing = names.filter((name) => name === 'cef' ? current.runtime : current.loader);
  const backupPath = existing.length ? await fs.mkdtemp(path.join(gamePath, '.legacy-cef-respaldo-')) : null;
  const backedUp = [];
  const installed = [];
  try {
    for (const name of existing) {
      await fs.rename(path.join(gamePath, name), path.join(backupPath, name));
      backedUp.push(name);
    }
    for (const name of names) {
      const target = path.join(gamePath, name);
      await fs.rename(path.join(staged, name), target);
      installed.push(name);
    }
  } catch (error) {
    try {
      for (const name of installed.reverse()) {
        await fs.rename(path.join(gamePath, name), path.join(staged, `failed-${name}`));
      }
      for (const name of backedUp.reverse()) {
        await fs.rename(path.join(backupPath, name), path.join(gamePath, name));
      }
      if (backupPath) await fs.rmdir(backupPath);
    } catch {
      const recovery = backupPath ? ` Los archivos anteriores están en ${backupPath}.` : '';
      throw new Error(`No se pudo terminar la instalación de CEF.${recovery} Cierra GTA y vuelve a pulsar Jugar.`, { cause: error });
    }
    throw error;
  }
  return backupPath;
}

async function ensureCef(gamePath, {
  onProgress = () => {},
  fetchAsset = globalThis.fetch,
  extract = extractClient,
  assets = release,
  downloadOptions,
} = {}) {
  onProgress({ phase: 'check' });
  let staged;
  try {
    const directory = await fs.realpath(gamePath);
    const current = await inspectCef(directory);
    if (current.complete && hasFile(current.loader) && await matchesPackage(directory, assets)) return { installed: false };
    // A verified Chromium runtime needs only the small custom client replacement.
    if (current.baseComplete && hasFile(current.loader) && await hasBundledClient(assets) && await matchesRuntimeBase(directory, assets)) {
      onProgress({ phase: 'install' });
      const backupPath = await installCustomClient(directory, assets);
      return { installed: true, backupPath };
    }

    staged = await fs.mkdtemp(path.join(directory, '.legacy-cef-descarga-'));
    const unpacked = path.join(staged, 'cliente');
    await fs.mkdir(unpacked);
    // Always replace the complete runtime when its version is unknown or mismatched.
    // Chromium binaries from different releases must not be mixed.
    const archive = await archiveCache(directory, assets.client);
    await downloadVerified(assets.client, releaseUrl + assets.client.name, archive, fetchAsset, onProgress, downloadOptions);
    onProgress({ phase: 'extract' });
    await extract(archive, unpacked);
    const extracted = await inspectCef(unpacked);
    if (!extracted.complete || !hasFile(extracted.loader) || !await matchesCore(unpacked, assets)) {
      const missing = [];
      for (const name of runtimeFiles) {
        if (!hasFile(await readEntry(path.join(unpacked, 'cef', name)))) missing.push(name);
      }
      const mismatched = [];
      if (!await matchesAsset(path.join(unpacked, 'cef.asi'), assets.loader)) mismatched.push('cef.asi');
      for (const [name, asset] of Object.entries(assets.core)) {
        if (!await matchesAsset(path.join(unpacked, 'cef', name), asset)) mismatched.push(name);
      }
      throw new Error('El paquete de CEF no incluye todos los archivos necesarios de la versión requerida. '
        + 'Archivos ausentes: ' + (missing.join(', ') || 'ninguno')
        + '; binarios incompatibles: ' + (mismatched.join(', ') || 'ninguno') + '.');
    }
    await fs.writeFile(path.join(unpacked, 'cef', markerName), JSON.stringify({
      archive: assets.client.sha256,
      libcef: await fileHash(path.join(unpacked, 'cef', 'libcef.dll')),
    }), { flag: 'wx' });

    if (await hasBundledClient(assets)) {
      await installCustomClient(unpacked, assets);
      if (!await matchesPackage(unpacked, assets)) throw new Error('El paquete personalizado no pasó la verificación.');
    }
    onProgress({ phase: 'install' });
    const backupPath = await installFiles(directory, unpacked, current);
    await fs.rm(archive, { force: true }).catch(() => {});
    await fs.rmdir(path.dirname(archive)).catch(() => {});
    return { installed: true, backupPath };
  } catch (error) {
    if (error.code === 'ENOSPC') throw new Error('Libera espacio en el disco donde está GTA para instalar CEF.', { cause: error });
    if (['EACCES', 'EPERM', 'EBUSY'].includes(error.code)) {
      throw new Error('No se pudo escribir CEF en la carpeta de GTA. Cierra GTA y SA-MP y comprueba los permisos de esa carpeta.', { cause: error });
    }
    throw error;
  } finally {
    if (staged) await fs.rm(staged, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

// Cache only successful verification in memory; file metadata changes invalidate it.
async function snapshot(directory) {
  const entries = ['cef', 'cef/locales', 'cef.asi', 'cef/' + markerName, ...runtimeFiles.map(name => 'cef/' + name)];
  const values = await Promise.all(entries.map(async name => {
    const stat = await readEntry(path.join(directory, name));
    const folder = name === 'cef' || name === 'cef/locales';
    if (!stat || (folder ? !stat.isDirectory() : !hasFile(stat))) return null;
    return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
  }));
  return values.some(value => value === null) ? null : JSON.stringify(values);
}

function createCefVerifier({ assets = release, verify = matchesPackage, install = ensureCef } = {}) {
  let cached = null;
  let pending = null;
  async function check(gamePath) {
    const directory = await fs.realpath(gamePath);
    if (pending?.directory === directory) return pending.promise;
    const promise = (async () => {
      const before = await snapshot(directory);
      if (before && cached?.directory === directory && cached.signature === before) return { ready: true, cached: true };
      if (cached?.directory === directory) cached = null;
      if (!before || !await verify(directory, assets)) return { ready: false, cached: false };
      const after = await snapshot(directory);
      if (after !== before) return { ready: false, cached: false };
      cached = { directory, signature: after };
      return { ready: true, cached: false };
    })();
    pending = { directory, promise };
    try { return await promise; }
    finally { if (pending?.promise === promise) pending = null; }
  }

  async function prepare(gamePath, options = {}) {
    if ((await check(gamePath)).ready) return { installed: false };
    const result = await install(gamePath, { ...options, assets });
    if (!(await check(gamePath)).ready) throw new Error('No se pudo verificar CEF después de prepararlo.');
    return result;
  }

  return { check, prepare };
}

module.exports = { ensureCef, createCefVerifier };
