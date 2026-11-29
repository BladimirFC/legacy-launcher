'use strict';

const fs = require('node:fs/promises');
const dns = require('node:dns/promises');
const { isIPv4 } = require('node:net');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { queryServer } = require('./samp.cjs');

const execFileAsync = promisify(execFile);
const POLL_MS = 2000;
const GAME_START_TIMEOUT_MS = 120_000;
const PLAYER_COUNT_REFRESH_MS = 30_000;
const LOG_READ_LIMIT = 64 * 1024;
const LOG_CHECKPOINT_BYTES = 128;
const DISCORD_LOGO_URL = 'https://raw.githubusercontent.com/BladimirFC/legacy-launcher/v0.1.10/assets/icon.png';

async function listGamePids() {
  const { stdout } = await execFileAsync('tasklist.exe', ['/NH', '/FO', 'CSV', '/FI', 'IMAGENAME eq gta_sa.exe'], {
    windowsHide: true, timeout: 2000,
  });
  return Array.from(stdout.matchAll(/^"gta_sa\.exe","(\d+)"/gim), (match) => Number(match[1]));
}

function gameIsRunning(pid) {
  try { return process.kill(pid, 0); }
  catch (error) { return error.code === 'EPERM'; }
}

async function readBytes(file, start, length) {
  const buffer = Buffer.alloc(length);
  if (!length) return buffer;
  const { bytesRead } = await file.read(buffer, 0, length, start);
  return buffer.subarray(0, bytesRead);
}

async function readChatlog(filename, previous, fromEnd = false) {
  let file;
  try { file = await fs.open(filename, 'r'); }
  catch (error) {
    if (error.code === 'ENOENT') return { cursor: null, reset: Boolean(previous), text: '' };
    throw error;
  }
  try {
    const { size, ino, birthtimeMs } = await file.stat();
    const sameFile = previous && ino === previous.ino && birthtimeMs === previous.birthtimeMs && size >= previous.offset;
    // SA-MP can truncate and rewrite the same file between two polls.
    const sameContent = sameFile && previous.tail.equals(await readBytes(file, previous.offset - previous.tail.length, previous.tail.length));
    const start = sameContent ? previous.offset : 0;
    const skipped = size - start > LOG_READ_LIMIT;
    const position = fromEnd ? size : Math.max(start, size - LOG_READ_LIMIT);
    const content = await readBytes(file, position, size - position);
    const offset = position + content.length;
    const tailSize = Math.min(offset, LOG_CHECKPOINT_BYTES);
    const tail = await readBytes(file, offset - tailSize, tailSize);
    const text = content.toString('latin1');
    return {
      cursor: { ino, birthtimeMs, offset, tail },
      reset: !sameContent || skipped,
      text: skipped ? text.slice(text.indexOf('\n') + 1) : text,
    };
  } finally { await file.close(); }
}

function readConnectionMessages(session, log, now) {
  if (log.reset) {
    session.target = null;
    session.joining = false;
    session.connection = null;
    session.partialLine = '';
  }
  const lines = (session.partialLine + log.text).split('\n');
  session.partialLine = lines.pop().slice(-4096);
  for (const line of lines) {
    const message = line.replace(/^(?:\xef\xbb\xbf)?\[\d{2}:\d{2}:\d{2}\]\s*/, '').trim();
    const destination = /^Connecting to ([\w.-]+):(\d{1,5})\.{3}$/i.exec(message);
    if (destination) {
      session.target = { host: destination[1].toLowerCase(), port: Number(destination[2]) };
      session.joining = false;
      session.connection = null;
    } else if (/^Connected\. Joining the game\.{3}$/i.test(message)) {
      session.joining = Boolean(session.target);
    } else if (/^Connected to \{[\da-f]{6}\}.+/i.test(message) && session.joining) {
      session.connection = { ...session.target, startedAt: Math.floor(now / 1000) };
      session.joining = false;
    } else if (/^(?:Server closed the connection\.|Lost connection to the server\.|The server is restarting\.|Connection rejected:|You are banned from this server\.|The server didn.t respond\.)/i.test(message)) {
      session.target = null;
      session.joining = false;
      session.connection = null;
    }
  }
}

function createGamePresence({ discord, chatlogPath, onIdle = () => {}, query = queryServer,
  getGamePids = listGamePids, isGameRunning = gameIsRunning, lookup = dns.lookup, now = Date.now, pollMs = POLL_MS }) {
  let session;
  let timer;

  function stop() {
    if (!session) return;
    session = null;
    clearTimeout(timer);
    discord.setActivity(null);
    onIdle();
  }

  function publish(current) {
    const connection = current.activeConnection;
    const count = current.count;
    discord.setActivity({
      type: 0,
      details: 'Legacy Roleplay',
      ...(count && { state: `${count.players}/${count.maxPlayers} jugadores` }),
      assets: { large_image: DISCORD_LOGO_URL, large_text: 'Legacy Launcher' },
      timestamps: { start: connection.startedAt },
    });
  }

  function updateActivity(current) {
    const { connection, hosts, serverPort, serverHost } = current;
    if (!connection || !hosts.has(connection.host) || connection.port !== serverPort) {
      if (current.activeConnection) discord.setActivity(null);
      current.activeConnection = null;
      return;
    }
    if (connection !== current.activeConnection) {
      current.activeConnection = connection;
      current.count = null;
      current.nextCountAt = 0;
    }
    publish(current);
    if (now() < current.nextCountAt) return;
    current.nextCountAt = now() + PLAYER_COUNT_REFRESH_MS;
    const queryHost = isIPv4(connection.host) ? connection.host : serverHost;
    void query(queryHost, serverPort).catch(() => null).then((count) => {
      if (session !== current || connection !== current.activeConnection) return;
      current.count = count;
      publish(current);
    });
  }

  async function poll(current) {
    try {
      if (!current.pid) {
        const pids = await getGamePids();
        if (session !== current) return;
        current.pid = pids.find((pid) => !current.originalPids.has(pid));
        if (!current.pid && now() >= current.expiresAt) stop();
      }
      if (current.pid && !isGameRunning(current.pid)) stop();
      if (session !== current || !current.pid) return;
      const log = await readChatlog(chatlogPath, current.cursor);
      if (session !== current) return;
      current.cursor = log.cursor;
      readConnectionMessages(current, log, now());
      updateActivity(current);
    } catch {
      if (session !== current) return;
      if (!current.pid && now() >= current.expiresAt) stop();
      if (current.activeConnection) {
        current.activeConnection = null;
        discord.setActivity(null);
      }
    } finally {
      if (session === current) timer = setTimeout(() => void poll(current), pollMs);
    }
  }

  return {
    get tracking() { return Boolean(session); },
    async prepare({ serverHost, serverPort }) {
      if (session) return null;
      const [originalPids, log] = await Promise.all([getGamePids(), readChatlog(chatlogPath, null, true)]);
      return { serverHost, serverPort, originalPids: new Set(originalPids), cursor: log.cursor };
    },
    start(prepared) {
      if (!prepared || session) return;
      const current = {
        ...prepared, hosts: new Set([prepared.serverHost]), expiresAt: now() + GAME_START_TIMEOUT_MS,
        partialLine: '', target: null, joining: false, connection: null, activeConnection: null,
      };
      session = current;
      void lookup(current.serverHost, { family: 4, all: true }).then((addresses) => {
        for (const { address } of addresses) current.hosts.add(address);
      }).catch(() => {});
      void poll(current);
    },
    stop,
  };
}

module.exports = { createGamePresence, listGamePids };
