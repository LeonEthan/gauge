#!/usr/bin/env node
/**
 * Real stdin/stdout 4-byte little-endian framed smoke test against the built
 * Native Messaging Host binary (dist/native-host/inkline-host).
 */
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';

const hostBin = path.resolve(process.cwd(), 'dist/native-host/inkline-host');
assert.ok(fs.existsSync(hostBin), `Native host binary not found at ${hostBin}`);

function encodeFrame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

function decodeFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset + 4 <= buf.length) {
    const len = buf.readUInt32LE(offset);
    offset += 4;
    if (offset + len > buf.length) break;
    frames.push(JSON.parse(buf.subarray(offset, offset + len).toString('utf8')));
    offset += len;
  }
  return frames;
}

const child = spawn(hostBin, [], {
  shell: false,
  stdio: ['pipe', 'pipe', 'pipe'],
});

const stdoutChunks = [];
const stderrChunks = [];
child.stdout.on('data', (c) => stdoutChunks.push(c));
child.stderr.on('data', (c) => stderrChunks.push(c));

// Send two consecutive framed messages, then immediately close stdin to also verify graceful drain
const pingFrame = encodeFrame({ id: 'smoke-ping-1', type: 'ping' });
const invalidFrame = encodeFrame({ id: 'smoke-bad-2', type: 'translate', preset: 'custom', customBinaryPath: 'bash', segments: ['hello'], targetLang: 'zh-CN' });

child.stdin.write(pingFrame);
child.stdin.write(invalidFrame);
child.stdin.end();

const exitCode = await new Promise((resolve, reject) => {
  child.on('error', reject);
  child.on('close', resolve);
});

const stderr = Buffer.concat(stderrChunks).toString('utf8');
assert.equal(exitCode, 0, `Expected exit code 0, got ${exitCode}. stderr: ${stderr}`);

const responses = decodeFrames(Buffer.concat(stdoutChunks));
assert.equal(responses.length, 2, `Expected 2 framed responses, got ${responses.length}`);

const pingRes = responses.find((r) => r.id === 'smoke-ping-1');
assert.ok(pingRes, 'Missing ping response');
assert.equal(pingRes.ok, true);
assert.equal(typeof pingRes.version, 'string');
assert.equal(typeof pingRes.availableClis, 'object');

const badRes = responses.find((r) => r.id === 'smoke-bad-2');
assert.ok(badRes, 'Missing security-rejection response');
assert.equal(badRes.ok, false);
assert.match(badRes.error, /forbidden/i);

console.log(
  `Native host smoke test PASSED: version=${pingRes.version}, availableClis=${JSON.stringify(pingRes.availableClis)}, shell-rejection verified.`
);
