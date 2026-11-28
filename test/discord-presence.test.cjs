'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { createDiscordRpc } = require('../lib/discord-rpc.cjs');
const { createGamePresence } = require('../lib/game-presence.cjs');

async function waitFor(predicate) {
  const deadline = Date.now() + 2500;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting for the activity');
    await delay(10);
  }
}

function lines(...messages) {
  return messages.map((message) => `[21:36:57] ${message}\r\n`).join('');
}

function join(host) {
  return lines(`Connecting to ${host}:7777...`, 'Connected. Joining the game...', 'Connected to {B9C9BF}Legacy Roleplay');
}

test('presence follows a fresh SA-MP connection, refreshes the count, and clears on disconnection or game exit', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-presence-'));
  const chatlogPath = path.join(directory, 'chatlog.txt');
  const connectedHost = '192.0.2.10';
  await fs.writeFile(chatlogPath, join(connectedHost));
  const activities = [];
  let gamePids = [100];
  let now = 1_000_000;
  let count = { players: 24, maxPlayers: 100 };
  let failQuery = false;
  let queries = 0;
  let polls = 0;
  let idle = false;
  const presence = createGamePresence({
    discord: { setActivity: (activity) => activities.push(activity) },
    chatlogPath,
    getGamePids: async () => gamePids,
    isGameRunning: (pid) => { polls++; return gamePids.includes(pid); },
    lookup: async () => [{ address: connectedHost }],
    now: () => now,
    pollMs: 10,
    onIdle: () => { idle = true; },
    query: async (host, port) => {
      assert.equal(host, connectedHost);
      assert.equal(port, 7777);
      queries++;
      if (failQuery) throw new Error('Query timeout');
      return count;
    },
  });
  t.after(async () => {
    presence.stop();
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  presence.start(await presence.prepare({ serverHost: 'legacy.test', serverPort: 7777 }));
  gamePids = [100, 200];
  await waitFor(() => polls >= 2);
  assert.deepEqual(activities, []);

  await fs.writeFile(chatlogPath, lines('{FFFFFF}SA-MP {B9C9BF}0.3.7 {FFFFFF}Started',
    `Connecting to ${connectedHost}:7777...`, 'Connected. Joining the game...'));
  const connectingPolls = polls;
  await waitFor(() => polls >= connectingPolls + 2);
  assert.deepEqual(activities, []);
  await fs.appendFile(chatlogPath, lines('Connected to {B9C9BF}Legacy Roleplay'));
  await waitFor(() => activities.at(-1)?.state === '24/100 jugadores');
  assert.deepEqual(activities.at(-1), {
    type: 0,
    details: 'Legacy Roleplay',
    state: '24/100 jugadores',
    assets: {
      large_image: 'https://raw.githubusercontent.com/BladimirFC/legacy-launcher/v0.1.10/assets/icon.png',
      large_text: 'Legacy Launcher',
    },
    timestamps: { start: 1000 },
  });
  assert.equal(queries, 1);

  count = { players: 32, maxPlayers: 100 };
  now += 30_000;
  await waitFor(() => activities.at(-1)?.state === '32/100 jugadores');
  assert.equal(activities.at(-1).timestamps.start, 1000);

  failQuery = true;
  now += 30_000;
  await waitFor(() => queries === 3 && activities.at(-1)?.details === 'Legacy Roleplay' && !activities.at(-1).state);

  await fs.appendFile(chatlogPath, lines('Lost connection to the server. Reconnecting..'));
  await waitFor(() => activities.at(-1) === null);
  const afterDisconnect = activities.length;
  await fs.appendFile(chatlogPath, join('192.0.2.99'));
  const otherServerPolls = polls;
  await waitFor(() => polls >= otherServerPolls + 2);
  assert.equal(activities.length, afterDisconnect);

  failQuery = false;
  await fs.appendFile(chatlogPath, join(connectedHost));
  await waitFor(() => activities.at(-1)?.state === '32/100 jugadores');
  assert.equal(activities.at(-1).timestamps.start, 1060);

  gamePids = [100];
  await waitFor(() => idle);
  assert.equal(presence.tracking, false);
  assert.equal(activities.at(-1), null);
});

function rpcFrame(opcode, message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

test('Discord IPC discovers an open pipe, sends and clears activity, and reconnects after Discord restarts', async (t) => {
  const prefix = process.platform === 'win32' ? '\\\\.\\pipe\\' : `${os.tmpdir()}${path.sep}`;
  const socketPath = `${prefix}legacy-rpc-${randomUUID()}`;
  const frames = [];
  const sockets = new Set();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on('error', () => client.destroy());
    client.once('close', () => sockets.delete(client));
    let buffer = Buffer.alloc(0);
    client.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 8 && buffer.length >= 8 + buffer.readUInt32LE(4)) {
        const opcode = buffer.readUInt32LE();
        const end = 8 + buffer.readUInt32LE(4);
        const body = JSON.parse(buffer.toString('utf8', 8, end));
        frames.push({ opcode, body });
        buffer = buffer.subarray(end);
        if (opcode === 0) {
          const ready = rpcFrame(1, { cmd: 'DISPATCH', evt: 'READY' });
          client.write(ready.subarray(0, 4));
          setImmediate(() => client.write(Buffer.concat([ready.subarray(4), rpcFrame(3, 'ping')])));
        }
      }
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve));
  let now = 1000;
  const applicationId = '123456789012345678';
  const rpc = createDiscordRpc(applicationId, { pipePaths: [`${socketPath}-missing`, socketPath], now: () => now });
  t.after(async () => {
    rpc.setActivity(null);
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  const activity = { type: 0, details: 'Legacy Roleplay', state: '24/100 jugadores' };
  rpc.setActivity(activity);
  await waitFor(() => frames.length === 3);
  assert.deepEqual(frames[0], { opcode: 0, body: { v: 1, client_id: applicationId } });
  assert.equal(frames[1].body.cmd, 'SET_ACTIVITY');
  assert.deepEqual(frames[1].body.args, { pid: process.pid, activity });
  assert.deepEqual(frames[2], { opcode: 4, body: 'ping' });

  for (const socket of sockets) socket.destroy();
  now += 15_000;
  await waitFor(() => {
    rpc.setActivity(activity);
    return frames.length === 6;
  });
  assert.deepEqual(frames[4].body.args.activity, activity);

  rpc.setActivity(null);
  await waitFor(() => frames.length === 7);
  assert.equal(frames[6].body.cmd, 'SET_ACTIVITY');
  assert.deepEqual(frames[6].body.args, { pid: process.pid, activity: null });
});
