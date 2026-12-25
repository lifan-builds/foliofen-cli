// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createFoliofenMcpServer,
  MCP_ATTRIBUTION,
  runStdioMcpServer,
} from '../src/core/mcp-server.js';
import { runStdioJsonRpcTransport } from '../src/core/mcp-stdio.js';
import { writeUpdateCacheFile } from '../src/core/update.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'src', 'cli.mjs');

function runMcpChildRoundTrip(args, messages, { framing = 'newline' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, 'mcp', ...args], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });

    for (const msg of messages) {
      const json = typeof msg === 'string' ? msg : JSON.stringify(msg);
      if (framing === 'content-length') {
        const len = Buffer.byteLength(json, 'utf8');
        child.stdin.write(`Content-Length: ${len}\r\n\r\n${json}`);
      } else {
        child.stdin.write(`${json}\n`);
      }
    }
    child.stdin.end();
  });
}

test('CLI mcp --demo completes full JSON-RPC 2.0 stdio protocol round-trip across all read-only tools and resources', async () => {
  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'mcp-roundtrip-test', version: '1.0.0' },
      },
    },
    {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    },
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'ping',
    },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
    },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_records', arguments: { category: 'test-results' } },
    },
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'search_records', arguments: { query: 'atorvastatin' } },
    },
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'get_record', arguments: { id: 'synthetic-visit-2026-01-14' } },
    },
    {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'get_lab_trends', arguments: { onlyOutOfRange: true } },
    },
    {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'list_medications', arguments: { activeOnly: true } },
    },
    {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'list_visits', arguments: { limit: 5 } },
    },
    {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'get_visit_prep_brief', arguments: { format: 'md' } },
    },
    {
      jsonrpc: '2.0',
      id: 11,
      method: 'resources/list',
    },
    {
      jsonrpc: '2.0',
      id: 12,
      method: 'resources/read',
      params: { uri: 'foliofen://brief/markdown' },
    },
  ];

  const { code, stdout, stderr } = await runMcpChildRoundTrip(['--demo'], requests);
  assert.equal(code, 0);
  assert.equal(stderr, '', 'mcp stdio server must not write update notices or noise to stderr');

  const responses = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(responses.length, 12, 'notifications must not produce responses');
  assert.deepEqual(responses.map((r) => r.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  const init = responses[0].result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.equal(init.serverInfo.name, 'foliofen-cli');
  assert.equal(init.serverInfo.title, 'Foliofen CLI');
  assert.equal(Object.prototype.hasOwnProperty.call(init.serverInfo, 'attribution'), false);
  assert.ok(init.instructions.includes(MCP_ATTRIBUTION));

  const tools = responses[2].result.tools;
  assert.deepEqual(tools.map((t) => t.name), [
    'list_records',
    'search_records',
    'get_record',
    'get_lab_trends',
    'list_medications',
    'list_visits',
    'get_visit_prep_brief',
    'report_issue',
  ]);
  for (const tool of tools) {
    if (tool.name === 'report_issue') {
      assert.deepEqual(tool.annotations, {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      });
    } else {
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.annotations.destructiveHint, false);
      assert.equal(tool.annotations.openWorldHint, false);
    }
    assert.equal(Object.prototype.hasOwnProperty.call(tool.inputSchema.properties, 'storePath'), false, `${tool.name} must not accept arbitrary storePath overrides`);
  }

  assert.equal(responses[3].result.structuredContent.totalMatching, 3);
  assert.ok(responses[4].result.structuredContent.totalMatching >= 1);
  assert.match(responses[4].result.structuredContent.matches[0].excerpt, /atorvastatin/i);
  assert.equal(responses[5].result.structuredContent.id, 'synthetic-visit-2026-01-14');
  assert.equal(responses[6].result.structuredContent.count, 2);
  assert.equal(responses[7].result.structuredContent.count, 2);
  assert.equal(responses[8].result.structuredContent.count, 2);
  assert.match(responses[9].result.content[0].text, /^# Foliofen Clinical Brief/);
  assert.equal(responses[10].result.resources.length, 2);
  assert.match(responses[11].result.contents[0].text, /Longitudinal Lab Trends/);
});

test('MCP server enforces startup --demo and --patient-label-exact locks and never mutates local store files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-mcp-isolation-'));
  const storePath = path.join(dir, 'store.json');
  const rawStore = `${JSON.stringify({
    version: 1,
    records: [
      {
        id: 'alice-lab',
        patient: { key: 'alice', label: 'Alice Demo' },
        category: 'test-results',
        recordType: 'test-result',
        title: 'Hemoglobin',
        date: '2026-04-01',
        rawText: 'Hemoglobin\nNormal range: 12.0 - 16.0 g/dL\nYour value is 13.4 g/dL',
        sourceUrl: 'https://mychart.example.org/results/alice',
      },
      {
        id: 'bob-secret-lab',
        patient: { key: 'bob', label: 'Bob Secret' },
        category: 'test-results',
        recordType: 'test-result',
        title: 'Glucose',
        date: '2026-04-01',
        rawText: 'Glucose\nNormal range: 70 - 99 mg/dL\nYour value is 145 mg/dL High',
        sourceUrl: 'https://mychart.example.org/results/bob',
      },
    ],
    indexCards: [],
  }, null, 2)}\n`;
  await writeFile(storePath, rawStore, 'utf8');

  const demoLocked = createFoliofenMcpServer({ storePath, demo: true });
  const demoResp = await demoLocked.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'list_records', arguments: { demo: false } },
  });
  assert.equal(demoResp.result.structuredContent.demo, true, '--demo server must ignore demo:false override');
  assert.equal(
    demoResp.result.structuredContent.records.some((r) => r.id === 'alice-lab' || r.id === 'bob-secret-lab'),
    false,
  );

  const { code, stdout } = await runMcpChildRoundTrip(
    ['--store', storePath, '--patient-label-exact', 'Alice Demo'],
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'list_records', arguments: { patientLabelExact: 'Bob Secret' } },
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_record', arguments: { id: 'bob-secret-lab' } },
      },
    ],
  );

  assert.equal(code, 0);
  const [listReply, getReply] = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(listReply.result.structuredContent.records.map((r) => r.id), ['alice-lab']);
  assert.equal(getReply.result.isError, true, 'locked patient scope must block reading other patients by ID');

  assert.equal(await readFile(storePath, 'utf8'), rawStore, 'store file must remain untouched');
  assert.deepEqual(await readdir(dir), ['store.json'], 'no temporary or sidecar files may be created');
});

test('runStdioMcpServer supports Content-Length framing, multi-byte UTF-8 splits, batches, and JSON-RPC error codes', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const writtenChunks = [];
  output.on('data', (chunk) => writtenChunks.push(Buffer.from(chunk)));

  const serverPromise = runStdioMcpServer({ input, output, demo: true });

  const clRequest = JSON.stringify({
    jsonrpc: '2.0',
    id: 'cl-1',
    method: 'tools/call',
    params: { name: 'get_lab_trends', arguments: { analyte: 'TSH', format: 'md' } },
  });
  const clFrame = Buffer.from(`Content-Length: ${Buffer.byteLength(clRequest, 'utf8')}\r\n\r\n${clRequest}`, 'utf8');
  input.write(clFrame.subarray(0, 7));
  input.write(clFrame.subarray(7, 29));
  input.write(clFrame.subarray(29));

  await new Promise((resolve) => setTimeout(resolve, 20));

  const batchAndErrors = [
    '{not-valid-json',
    JSON.stringify({ jsonrpc: '1.0', id: 'bad-ver', method: 'ping' }),
    JSON.stringify({ jsonrpc: '2.0', id: 'no-method', method: 'unknown/method' }),
    JSON.stringify({ jsonrpc: '2.0', id: 'bad-tool', method: 'tools/call', params: { name: 'delete_records' } }),
    JSON.stringify([
      { jsonrpc: '2.0', id: 'b1', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'b2', method: 'resources/read', params: { uri: 'foliofen://unknown' } },
    ]),
  ];
  for (const line of batchAndErrors) {
    input.write(`${line}\n`);
  }
  input.end();

  await serverPromise;

  const rawOutput = Buffer.concat(writtenChunks).toString('utf8');
  assert.match(rawOutput, /^Content-Length: \d+\r\n\r\n/);

  const headerEnd = rawOutput.indexOf('\r\n\r\n');
  const declaredBytes = Number(rawOutput.slice(0, headerEnd).match(/Content-Length:\s*(\d+)/)[1]);
  const bodyBuffer = Buffer.from(rawOutput.slice(headerEnd + 4), 'utf8');
  const firstJson = bodyBuffer.subarray(0, declaredBytes).toString('utf8');
  const firstParsed = JSON.parse(firstJson);
  assert.equal(firstParsed.id, 'cl-1');
  assert.match(firstParsed.result.content[0].text, /↑ rising/);

  const remainingLines = bodyBuffer.subarray(declaredBytes).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(remainingLines[0].error.code, -32700);
  assert.equal(remainingLines[1].error.code, -32600);
  assert.equal(remainingLines[2].error.code, -32601);
  assert.equal(remainingLines[3].error.code, -32602);
  assert.equal(Array.isArray(remainingLines[4]), true);
  assert.equal(remainingLines[4].length, 2);
  assert.equal(remainingLines[4][0].id, 'b1');
  assert.equal(remainingLines[4][1].error.code, -32602);
});

test('CLI mcp serves exported JSONL files directly and leaves missing stores untouched', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-mcp-jsonl-'));
  const jsonlPath = path.join(dir, 'exported.jsonl');
  const lines = [
    { type: 'manifest', schemaVersion: 1, generatedAt: '2026-09-01T10:00:00.000Z', recordCount: 1, chunkCount: 1 },
    {
      type: 'record',
      recordId: 'jsonl-lab-1',
      patient: { key: 'pat-1', label: 'Synthetic JSONL Patient' },
      category: 'test-results',
      recordType: 'test-result',
      title: 'Ferritin',
      date: '2026-09-01',
      dateIso: '2026-09-01',
      sourceUrl: 'https://mychart.example.org/results/ferritin',
    },
    {
      type: 'chunk',
      chunkId: 'jsonl-lab-1:chunk:0001',
      recordId: 'jsonl-lab-1',
      chunkIndex: 0,
      chunkCount: 1,
      text: 'Ferritin\nNormal range: 30 - 400 ng/mL\nYour value is 18 ng/mL Low',
      charStart: 0,
      charEnd: 65,
    },
  ];
  await writeFile(jsonlPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');

  const { code, stdout } = await runMcpChildRoundTrip(
    ['--store', jsonlPath],
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_lab_trends', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_visit_prep_brief', arguments: { format: 'json' } },
      },
    ],
  );
  assert.equal(code, 0);
  const [trendsResp, briefResp] = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(trendsResp.result.structuredContent.labTrends[0].analyte, 'Ferritin');
  assert.equal(trendsResp.result.structuredContent.labTrends[0].latest.flag, 'Low');
  assert.equal(briefResp.result.structuredContent.scope.sourceFormat, 'jsonl-export');
});

test('runStdioMcpServer handles Content-Type arriving before Content-Length without spurious -32700 errors', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const writtenChunks = [];
  output.on('data', (chunk) => writtenChunks.push(Buffer.from(chunk)));

  const serverPromise = runStdioMcpServer({ input, output, demo: true });

  const body = JSON.stringify({ jsonrpc: '2.0', id: 'ct-1', method: 'ping' });
  const frame = Buffer.from(
    `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`,
    'utf8',
  );
  input.write(frame.subarray(0, 10));
  input.write(frame.subarray(10, 48));
  input.write(frame.subarray(48));
  input.end();

  await serverPromise;

  const rawOutput = Buffer.concat(writtenChunks).toString('utf8');
  assert.doesNotMatch(rawOutput, /-32700/);
  const sep = rawOutput.indexOf('\r\n\r\n');
  assert.ok(sep > 0);
  const declaredLen = Number(rawOutput.slice(0, sep).match(/Content-Length:\s*(\d+)/i)[1]);
  const parsedBody = JSON.parse(rawOutput.slice(sep + 4));
  assert.equal(Buffer.byteLength(rawOutput.slice(sep + 4), 'utf8'), declaredLen);
  assert.deepEqual(parsedBody, { jsonrpc: '2.0', id: 'ct-1', result: {} });
});

test('runStdioJsonRpcTransport recovers serial promise queue after EPIPE write errors and handler exceptions', async () => {
  const input = new PassThrough();
  const written = [];
  const writeErrors = [];
  let writeAttempts = 0;
  const flakyOutput = {
    write(chunk) {
      writeAttempts += 1;
      if (writeAttempts === 1) {
        const err = new Error('write EPIPE');
        err.code = 'EPIPE';
        throw err;
      }
      written.push(String(chunk));
      return true;
    },
    on() {},
    off() {},
  };

  let callIndex = 0;
  const transportPromise = runStdioJsonRpcTransport({
    input,
    output: flakyOutput,
    onWriteError: (err) => writeErrors.push(err),
    handleMessage: async (msg) => {
      callIndex += 1;
      if (callIndex === 2) {
        throw new Error('unexpected handler crash');
      }
      return { jsonrpc: '2.0', id: msg.id, result: { ok: msg.id } };
    },
  });

  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' })}\n`);
  input.end();

  await transportPromise;

  assert.equal(writeErrors.length, 1);
  assert.equal(writeErrors[0].code, 'EPIPE');
  const parsed = written.join('').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, 2);
  assert.equal(parsed[0].error.code, -32603);
  assert.equal(parsed[1].id, 3);
  assert.deepEqual(parsed[1].result, { ok: 3 });
});

test('live MCP server rejects arguments.demo=true instead of substituting synthetic demo records', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-mcp-live-demo-'));
  const storePath = path.join(dir, 'store.json');
  await writeFile(storePath, JSON.stringify({
    version: 1,
    records: [
      {
        id: 'real-lab-1',
        patient: { key: 'real-patient', label: 'Real Patient' },
        category: 'test-results',
        recordType: 'test-result',
        title: 'Hemoglobin',
        date: '2026-04-01',
        rawText: 'Hemoglobin\nNormal range: 12.0 - 16.0 g/dL\nYour value is 13.4 g/dL',
      },
    ],
    indexCards: [],
  }), 'utf8');

  const liveServer = createFoliofenMcpServer({ storePath, demo: false });

  const listDemoAttempt = await liveServer.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'list_records', arguments: { demo: true } },
  });
  assert.equal(listDemoAttempt.result.isError, true);
  assert.match(listDemoAttempt.result.content[0].text, /Cannot enable demo mode on a live clinical MCP server/);

  const briefDemoAttempt = await liveServer.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'get_visit_prep_brief', arguments: { demo: true } },
  });
  assert.equal(briefDemoAttempt.result.isError, true);

  const liveList = await liveServer.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'list_records', arguments: { demo: false } },
  });
  assert.equal(liveList.result.isError, false);
  assert.equal(liveList.result.structuredContent.demo, false);
  assert.deepEqual(liveList.result.structuredContent.records.map((r) => r.id), ['real-lab-1']);
});

test('MCP server enforces strict schema validation and gates 2025-06-18-only fields by negotiated protocolVersion', async () => {
  const server = createFoliofenMcpServer({ demo: true });

  const extraProp = await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'list_records', arguments: { storePath: '/etc/passwd' } },
  });
  assert.equal(extraProp.error.code, -32602);
  assert.match(extraProp.error.message, /Unexpected argument/);

  const badEnum = await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'get_lab_trends', arguments: { format: 'xml' } },
  });
  assert.equal(badEnum.error.code, -32602);
  assert.match(badEnum.error.message, /Invalid value for format/);

  const missingQuery = await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'search_records', arguments: {} },
  });
  assert.equal(missingQuery.error.code, -32602);
  assert.match(missingQuery.error.message, /Missing required argument.*query/);

  const blankQuery = await server.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'search_records', arguments: { query: '   ' } },
  });
  assert.equal(blankQuery.error.code, -32602);

  const wrongType = await server.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'list_records', arguments: { limit: '10' } },
  });
  assert.equal(wrongType.error.code, -32602);

  const init2024 = await server.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05' },
  });
  assert.equal(init2024.result.protocolVersion, '2024-11-05');
  assert.equal(Object.prototype.hasOwnProperty.call(init2024.result.serverInfo, 'title'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(init2024.result.serverInfo, 'attribution'), false);

  const tools2024 = await server.handleMessage({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/list',
  });
  for (const tool of tools2024.result.tools) {
    assert.equal(Object.prototype.hasOwnProperty.call(tool, 'title'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(tool, 'annotations'), false);
  }
  const searchTool = tools2024.result.tools.find((t) => t.name === 'search_records');
  assert.deepEqual(searchTool.inputSchema.required, ['query']);

  const call2024 = await server.handleMessage({
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: { name: 'list_records', arguments: {} },
  });
  assert.equal(call2024.result.isError, false);
  assert.equal(Object.prototype.hasOwnProperty.call(call2024.result, 'structuredContent'), false);

  const init202503 = await server.handleMessage({
    jsonrpc: '2.0',
    id: 9,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  assert.equal(init202503.result.protocolVersion, '2025-03-26');
  assert.equal(Object.prototype.hasOwnProperty.call(init202503.result.serverInfo, 'title'), false);
  const tools202503 = await server.handleMessage({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/list',
  });
  for (const tool of tools202503.result.tools) {
    assert.equal(Object.prototype.hasOwnProperty.call(tool, 'title'), false);
    assert.equal(tool.annotations.readOnlyHint, tool.name !== 'report_issue');
  }
  const call202503 = await server.handleMessage({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'list_records', arguments: {} },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(call202503.result, 'structuredContent'), false);
});

test('MCP initialize reads cached auto-update state without blocking, kicks off background check, and triggers detached auto-update', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'foliofen-mcp-autoupdate-'));
  const cachePath = path.join(tempDir, 'update-check.json');
  const npxRoot = path.join(tempDir, '_npx', 'deadbeef');
  const npxPkgRoot = path.join(npxRoot, 'node_modules', '@lifan-builds', 'foliofen-cli');
  await mkdir(npxPkgRoot, { recursive: true });
  await writeFile(path.join(npxRoot, 'package.json'), '{}', 'utf8');

  const nowSec = 1_700_000_000;

  // Case 1: auto_updated_to is newer than currentVersion -> initialize immediately appends restart notice.
  writeUpdateCacheFile(cachePath, {
    checked_ts: nowSec,
    checked_at: '2026-12-01T00:00:00Z',
    latest_version: '0.5.0',
    auto_updated_to: '0.5.0',
  });
  let fetchCalled = 0;
  let spawnCalled = 0;
  const updatedServer = createFoliofenMcpServer({
    demo: true,
    updateOptions: {
      allowInTests: true,
      env: {},
      cachePath,
      packageRoot: npxPkgRoot,
      currentVersion: '0.1.4',
      nowFn: () => nowSec,
      fetchImpl: async () => {
        fetchCalled += 1;
        return { ok: true, status: 200, async text() { return JSON.stringify({ version: '0.5.0' }); } };
      },
      spawnImpl: () => {
        spawnCalled += 1;
        return { pid: 1001, unref() {} };
      },
    },
  });
  const initUpdated = await updatedServer.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  assert.ok(
    initUpdated.result.instructions.includes(
      'Foliofen CLI auto-updated to v0.5.0 in the background; restart/reload the MCP server to activate.',
    ),
  );
  assert.equal(fetchCalled, 0, 'fresh cache should skip network check');
  assert.equal(spawnCalled, 0, 'already auto-updated version should not re-spawn worker');

  // Case 2: update available with auto-update disabled (DISABLE_AUTOUPDATER=1) -> manual instruction appended, zero spawn.
  const disabledCachePath = path.join(tempDir, 'disabled-update-check.json');
  writeUpdateCacheFile(disabledCachePath, {
    checked_ts: nowSec,
    checked_at: '2026-12-01T00:00:00Z',
    latest_version: '0.6.0',
  });
  let disabledSpawns = 0;
  const disabledServer = createFoliofenMcpServer({
    demo: true,
    updateOptions: {
      allowInTests: true,
      env: { DISABLE_AUTOUPDATER: '1' },
      cachePath: disabledCachePath,
      packageRoot: npxPkgRoot,
      currentVersion: '0.1.4',
      nowFn: () => nowSec,
      spawnImpl: () => {
        disabledSpawns += 1;
        return { pid: 1002, unref() {} };
      },
    },
  });
  const initDisabled = await disabledServer.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  assert.match(initDisabled.result.instructions, /Update available: Foliofen CLI v0\.1\.4 -> v0\.6\.0/);
  assert.equal(disabledSpawns, 0);

  // Case 3: stale/empty cache + slow network -> initialize returns immediately without waiting, background fetch triggers detached auto-update.
  const bgCachePath = path.join(tempDir, 'bg-update-check.json');
  let resolveSlowFetch;
  const slowFetchGate = new Promise((resolve) => {
    resolveSlowFetch = resolve;
  });
  let bgCheckPromise = null;
  const spawnedWorkers = [];
  const bgServer = createFoliofenMcpServer({
    demo: true,
    updateOptions: {
      allowInTests: true,
      env: {},
      cachePath: bgCachePath,
      packageRoot: npxPkgRoot,
      currentVersion: '0.1.4',
      nowFn: () => nowSec,
      fetchImpl: async () => {
        await slowFetchGate;
        return { ok: true, status: 200, async text() { return JSON.stringify({ version: '0.7.0' }); } };
      },
      spawnImpl: (cmd, args, opts) => {
        spawnedWorkers.push({ cmd, args, opts });
        return { pid: 9001, unref() {} };
      },
      onBackgroundCheck: (promise) => {
        bgCheckPromise = promise;
      },
    },
  });

  const startedAt = Date.now();
  const initBg = await bgServer.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 200, `initialize must not block on background network fetch (took ${elapsedMs}ms)`);
  assert.ok(initBg.result.instructions.includes(MCP_ATTRIBUTION));
  assert.equal(spawnedWorkers.length, 0, 'spawn should happen after background fetch finds newer version');
  assert.ok(bgCheckPromise, 'background update check should have started');

  resolveSlowFetch();
  await bgCheckPromise;
  assert.equal(spawnedWorkers.length, 1);
  assert.equal(spawnedWorkers[0].cmd, process.execPath);
  assert.equal(spawnedWorkers[0].opts.detached, true);
  assert.equal(spawnedWorkers[0].opts.stdio, 'ignore');
  assert.ok(spawnedWorkers[0].args.includes('--background-apply'));
  bgServer.close();
});
