'use strict';
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: sleep } = require('node:timers/promises');

const permanent = (message) => Object.assign(new Error(message), { permanent: true });
async function sizeOf(filename) {
  try {
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) throw permanent('El archivo parcial de CEF no es un archivo local válido.');
    return stat.size;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}
async function hashFile(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
async function transfer(asset, url, destination, fetchAsset, onProgress, idleMs) {
  const offset = await sizeOf(destination);
  if (offset > asset.size) { await fs.unlink(destination); throw new Error('El archivo parcial supera el tamaño esperado.'); }
  if (offset === asset.size) {
    if (await hashFile(destination) === asset.sha256) {
      onProgress({ phase: 'download', percent: 100 });
      return;
    }
    await fs.unlink(destination);
    throw new Error('El archivo descargado de CEF no pasó la verificación.');
  }
  const controller = new AbortController();
  let timer;
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error('CEF download stalled')), idleMs);
  };
  let response;
  refresh();
  try {
    const headers = { 'Accept-Encoding': 'identity' };
    if (offset) headers.Range = 'bytes=' + offset + '-';
    response = await fetchAsset(url, { headers, signal: controller.signal });
    if (!response.ok || !response.body) {
      const status = response.status;
      if (status === 416 && offset) {
        await fs.unlink(destination);
        throw new Error('El servidor rechazó el rango de descarga. Se reiniciará el archivo.');
      }
      if (status === 408 || status === 429 || status >= 500) throw new Error('Error temporal HTTP ' + status + '.');
      throw permanent('No se pudo descargar CEF (HTTP ' + status + ').');
    }
    let start = 0;
    let end = asset.size - 1;
    if (response.status === 206) {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
      if (!range || Number(range[1]) !== offset || Number(range[3]) !== asset.size ||
          Number(range[2]) < offset || Number(range[2]) >= asset.size ||
          !['identity', null].includes(response.headers.get('content-encoding'))) {
        throw new Error('El servidor devolvió un rango de CEF inválido.');
      }
      start = offset;
      end = Number(range[2]);
    } else if (response.status !== 200) {
      throw new Error('Respuesta HTTP inesperada: ' + response.status);
    }
    // A server that ignores Range returns the entire file; never append that response.
    let received = start;
    let lastPercent = Math.floor(received * 100 / asset.size);
    onProgress({ phase: 'download', percent: lastPercent });
    const meter = new Transform({
      transform(chunk, _encoding, done) {
        refresh();
        received += chunk.length;
        if (received > end + 1 || received > asset.size) return done(new Error('La descarga de CEF supera el tamaño esperado.'));
        const percent = Math.floor(received * 100 / asset.size);
        if (percent >= lastPercent + 2 && percent < 100) {
          lastPercent = percent;
          onProgress({ phase: 'download', percent });
        }
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(destination, { flags: start ? 'a' : 'w' }), { signal: controller.signal });
    if (received !== end + 1 || received !== asset.size) throw new Error('La descarga de CEF llegó incompleta.');
    if (await sizeOf(destination) !== asset.size || await hashFile(destination) !== asset.sha256) {
      await fs.unlink(destination);
      throw new Error('El archivo descargado de CEF no pasó la verificación.');
    }
    onProgress({ phase: 'download', percent: 100 });
  } finally {
    clearTimeout(timer);
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
  }
}
async function downloadVerified(asset, url, destination, fetchAsset, onProgress, {
  attempts = 6, idleMs = 90000, retryDelayMs = 1000,
} = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await transfer(asset, url, destination, fetchAsset, onProgress, idleMs);
      return;
    } catch (error) {
      if (error.permanent || ['ENOSPC', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
      lastError = error;
      if (attempt < attempts) {
        const bytes = await sizeOf(destination);
        onProgress({ phase: 'download', percent: Math.min(99, Math.floor(bytes * 100 / asset.size)), attempt: attempt + 1, attempts, retrying: true });
        await sleep(Math.min(retryDelayMs * 2 ** (attempt - 1), 15000));
      }
    }
  }
  throw new Error('La descarga de CEF se interrumpió o no pasó la verificación. Comprueba tu conexión y vuelve a pulsar Jugar; se conservará el avance válido.', { cause: lastError });
}
module.exports = { downloadVerified };
