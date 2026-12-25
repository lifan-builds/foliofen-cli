#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSyntheticClinicalDemoStore } from '../../../src/core/demo.js';
import { JsonMedicalStore } from '../../../src/storage/json-store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = path.join(ROOT, 'src/cli.mjs');
const skipGates = process.argv.includes('--skip-gates');
const evidenceDir = process.env.FF_EVIDENCE
  ? path.resolve(process.env.FF_EVIDENCE)
  : mkdtempSync(path.join(os.tmpdir(), 'verify-ff-evidence.'));
const scratchDir = mkdtempSync(path.join(os.tmpdir(), 'verify-ff-scratch.'));
const homeDir = path.join(scratchDir, 'home');
const dataDir = path.join(scratchDir, 'data');

mkdirSync(evidenceDir, { recursive: true });
mkdirSync(homeDir, { recursive: true });
mkdirSync(dataDir, { recursive: true });

const isolatedEnv = {
  ...process.env,
  HOME: homeDir,
  MYCHART_CLI_HOME: dataDir,
  DISABLE_AUTOUPDATER: '1',
  FOLIOFEN_NO_UPDATE_CHECK: '1',
};

function runCli(args, { input } = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    env: isolatedEnv,
    encoding: 'utf8',
    input,
  });
}

function saveEvidence(name, content) {
  writeFileSync(path.join(evidenceDir, name), content, 'utf8');
  return content;
}

const EXPECTED_TOOLS = [
  'list_records',
  'search_records',
  'get_record',
  'get_lab_trends',
  'list_medications',
  'list_visits',
  'get_visit_prep_brief',
  'report_issue',
];

const EVIDENCE_FILES = [
  'version.txt',
  'help.txt',
  'empty-records.json',
  'demo.txt',
  'brief-demo.md',
  'brief-demo.json',
  'records-list.json',
  'record-show.json',
  'export-jsonl-summary.json',
  'export-inspect.json',
  'export-md-summary.json',
  'report-issue-draft.json',
  'mcp-demo.jsonl',
];

try {
  const versionOut = saveEvidence('version.txt', runCli(['--version']));
  assert.ok(versionOut.includes('Based on Foliofen CLI by lifan-builds'), 'missing attribution in --version');

  const helpOut = saveEvidence('help.txt', runCli(['--help']));
  assert.ok(helpOut.includes('foliofen-cli') && helpOut.includes('brief') && helpOut.includes('mcp'), 'incomplete --help');

  const emptyRecords = JSON.parse(saveEvidence('empty-records.json', runCli(['records', 'list', '--json'])));
  assert.deepEqual(emptyRecords, [], 'empty isolated store must return []');

  const demoOut = saveEvidence('demo.txt', runCli(['demo']));
  assert.ok(demoOut.includes('Records: 2') && demoOut.includes('JSONL chunks: 2'), 'unexpected demo output');

  const briefMd = saveEvidence('brief-demo.md', runCli(['brief', '--demo', '--format', 'md']));
  assert.ok(briefMd.startsWith('# Foliofen Clinical Brief'), 'unexpected brief markdown header');

  const briefJson = JSON.parse(saveEvidence('brief-demo.json', runCli(['brief', '--demo', '--format', 'json'])));
  assert.equal(briefJson.demo, true);
  assert.ok(briefJson.scope?.totalMatchingRecords > 0);
  assert.ok(briefJson.labTrends?.length > 0);
  assert.ok(briefJson.medications?.length > 0);
  assert.ok(briefJson.visits?.length > 0);
  assert.ok(briefJson.visitPrepQuestions?.length > 0);

  const demo = buildSyntheticClinicalDemoStore();
  await new JsonMedicalStore({ storePath: path.join(dataDir, 'store.json') }).writeStore({
    records: demo.records,
    indexCards: demo.cards,
    syncMetadata: demo.syncMetadata,
  });

  const recordsList = JSON.parse(saveEvidence('records-list.json', runCli(['records', 'list', '--json'])));
  assert.equal(recordsList.length, demo.records.length);

  const targetId = demo.records[0].id;
  const shown = JSON.parse(saveEvidence('record-show.json', runCli(['records', 'show', '--id', targetId, '--json'])));
  assert.equal(shown.id, targetId);

  const jsonlPath = path.join(scratchDir, 'export.jsonl');
  const jsonlSummary = JSON.parse(
    saveEvidence('export-jsonl-summary.json', runCli(['export', 'jsonl', '--all', '--output', jsonlPath, '--json-summary'])),
  );
  assert.equal(jsonlSummary.outputPath, '[private output path]');
  assert.equal(jsonlSummary.recordCount, demo.records.length);

  const inspected = JSON.parse(saveEvidence('export-inspect.json', runCli(['export', 'inspect', jsonlPath, '--json'])));
  assert.equal(inspected.recordCount, demo.records.length);
  assert.ok(inspected.chunkCount >= demo.records.length);
  assert.equal(inspected.duplicateCounts?.totalDuplicateRecords, 0);

  const mdPath = path.join(scratchDir, 'export.md');
  const mdSummary = JSON.parse(
    saveEvidence('export-md-summary.json', runCli(['export', 'markdown', '--all', '--output', mdPath, '--json-summary'])),
  );
  assert.equal(mdSummary.outputPath, '[private output path]');
  assert.equal(mdSummary.recordCount, demo.records.length);

  const issueDraft = JSON.parse(
    saveEvidence(
      'report-issue-draft.json',
      runCli([
        'report-issue',
        '--category',
        'bug',
        '--title',
        'Synthetic verification draft report',
        '--description',
        'Synthetic description verifying draft_ready output with zero PHI or secrets.',
        '--tool-name',
        'get_lab_trends',
        '--json',
      ]),
    ),
  );
  assert.equal(issueDraft.status, 'draft_ready');
  assert.equal(issueDraft.confirmedByUser, false);
  assert.ok(issueDraft.githubIssueUrl.startsWith('https://github.com/lifan-builds/foliofen-cli/issues/new?'));

  const mcpInput = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'verify', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_lab_trends', arguments: { onlyOutOfRange: true } } },
  ].map((msg) => JSON.stringify(msg)).join('\n') + '\n';

  const mcpRaw = saveEvidence('mcp-demo.jsonl', runCli(['mcp', '--demo'], { input: mcpInput }));
  const mcpLines = mcpRaw.trim().split('\n');
  assert.equal(mcpLines.length, 4, 'expected 4 JSON-RPC lines with zero stdout noise');
  const [initRes, toolsRes, resourcesRes, callRes] = mcpLines.map((line) => JSON.parse(line));
  assert.ok(initRes.result?.instructions?.includes('Based on Foliofen CLI by lifan-builds'));
  const toolNames = (toolsRes.result?.tools || []).map((tool) => tool.name);
  assert.deepEqual(toolNames, EXPECTED_TOOLS);
  const resourceUris = (resourcesRes.result?.resources || []).map((res) => res.uri);
  assert.deepEqual(resourceUris, ['foliofen://brief/markdown', 'foliofen://brief/json']);
  assert.equal(callRes.result?.isError, false);
  assert.ok((callRes.result?.structuredContent?.labTrends || []).length > 0);

  if (!skipGates) {
    for (const args of [['test'], ['run', 'check:legal'], ['run', 'check:release']]) {
      execFileSync('npm', args, { cwd: ROOT, stdio: 'inherit' });
    }
  }
} finally {
  rmSync(scratchDir, { recursive: true, force: true });
}

assert.equal(existsSync(scratchDir), false, 'scratch dir must be removed on cleanup');
for (const file of EVIDENCE_FILES) {
  assert.ok(existsSync(path.join(evidenceDir, file)), `missing surviving evidence file: ${file}`);
}

console.log(`verify-foliofen-cli passed (${EVIDENCE_FILES.length} evidence files in ${evidenceDir})`);
