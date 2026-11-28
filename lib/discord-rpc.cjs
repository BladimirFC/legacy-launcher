'use strict';

const { createConnection } = require('node:net');
const { randomUUID } = require('node:crypto');

const HANDSHAKE = 0;
const FRAME = 1;
const CLOSE = 2;
const PING = 3;
const PONG = 4;
const MAX_PAYLOAD = 64 * 1024;
const CONNECT_TIMEOUT_MS = 3000;
const RETRY_MS = 15_000;

function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const frame = Buffer.alloc(8 + body.length);
  frame.writeUInt32LE(opcode, 0);
  frame.writeUInt32LE(body.length, 4);
  body.copy(frame, 8);
  return frame;
}

function activityFrame(activity, nonce) {
  return encodeFrame(FRAME, { cmd: 'SET_ACTIVITY', nonce, args: { pid: process.pid, activity } });
}

function createDiscordRpc(applicationId, {
  pipePaths = Array.from({ length: 10 }, (_, index) => `\\\\?\\pipe\\discord-ipc-${index}`),
  now = Date.now,
} = {}) {
  let connection;
  let activity = null;
  let retryAt = 0;

  function publish(current) {
    if (!current.ready || !activity) return;
    const serialized = JSON.stringify(activity);
    if (current.sent === serialized) return;
    current.sent = serialized;
    current.nonce = randomUUID();
    current.socket.write(activityFrame(activity, current.nonce));
  }

  function connect(index) {
    if (!pipePaths[index] || !activity) return;
    const socket = createConnection(pipePaths[index]);
    const current = { socket, ready: false, sent: null, nonce: null };
    connection = current;
    let buffer = Buffer.alloc(0);
    const timeout = setTimeout(() => socket.destroy(), CONNECT_TIMEOUT_MS);

    socket.once('connect', () => socket.write(encodeFrame(HANDSHAKE, { v: 1, client_id: applicationId })));
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      clearTimeout(timeout);
      if (connection !== current) return;
      connection = null;
      if (!current.ready) connect(index + 1);
    });
    socket.on('data', (chunk) => {
      if (connection !== current) return;
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      while (buffer.length >= 8) {
        const opcode = buffer.readUInt32LE(0);
        const length = buffer.readUInt32LE(4);
        if (length > MAX_PAYLOAD || opcode === CLOSE) { socket.destroy(); return; }
        if (buffer.length < 8 + length) return;
        const payload = buffer.subarray(8, 8 + length);
        buffer = buffer.subarray(8 + length);
        if (opcode === PING) socket.write(encodeFrame(PONG, payload));
        if (opcode !== FRAME) continue;
        let message;
        try { message = JSON.parse(payload.toString('utf8')); } catch { socket.destroy(); return; }
        if (message?.cmd === 'DISPATCH' && message.evt === 'READY') {
          clearTimeout(timeout);
          current.ready = true;
          publish(current);
        } else if (message?.evt === 'ERROR' && message.nonce === current.nonce) {
          retryAt = now() + RETRY_MS;
          socket.destroy();
          return;
        }
      }
    });
  }

  return {
    setActivity(next) {
      activity = next;
      if (!next) {
        const current = connection;
        connection = null;
        retryAt = 0;
        if (current?.ready) {
          current.socket.setTimeout(CONNECT_TIMEOUT_MS, () => current.socket.destroy());
          current.socket.end(activityFrame(null, randomUUID()));
        } else current?.socket.destroy();
      } else if (connection) {
        publish(connection);
      } else if (now() >= retryAt) {
        retryAt = now() + RETRY_MS;
        connect(0);
      }
    },
  };
}

module.exports = { createDiscordRpc };
