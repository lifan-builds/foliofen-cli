// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { detachLaunchedBrowserForOneShot, main } from '../src/cli.mjs';

test('CLI --version prints the AGPL attribution', async () => {
  let output = '';
  const originalWrite = process.stdout.write;
  process.stdout.write = (chunk) => {
    output += chunk;
    return true;
  };
  try {
    await main(['--version']);
  } finally {
    process.stdout.write = originalWrite;
  }

  assert.match(output, /Based on Foliofen CLI by lifan-builds \(https:\/\/github\.com\/lifan-builds\/foliofen-cli\)/);
});

test('CLI help advertises agent-facing commands', async () => {
  let output = '';
  const originalWrite = process.stdout.write;
  process.stdout.write = (chunk) => {
    output += chunk;
    return true;
  };
  try {
    await main(['--help']);
  } finally {
    process.stdout.write = originalWrite;
  }

  assert.match(output, /browser start/);
  assert.match(output, /browser ensure/);
  assert.match(output, /brief \[--format md\|json\]/);
  assert.match(output, /mcp \[--demo\]/);
  assert.match(output, /sync \[--login\]/);
  assert.match(output, /--seed-url URL/);
  assert.match(output, /records list/);
  for (const format of ['markdown', 'jsonl']) {
    const synopsis = output.split('\n').find((line) => line.includes(`export ${format} `));
    for (const option of ['--require-active-patient TEXT', '--patient TEXT', '--patient-key KEY']) {
      assert.ok(synopsis?.includes(`[${option}]`), `${format} help should include ${option}`);
    }
  }
  assert.match(output, /export inspect/);
  assert.doesNotMatch(output, /\bask\b/);
  assert.doesNotMatch(output, /\b(?:AI|LLM|medical advice)\b/i);
});

test('command-group help exits successfully before accessing the store', () => {
  for (const [group, help] of [['records', 'help'], ['browser', '--help'], ['export', '-h'], ['brief', '--help'], ['mcp', 'help']]) {
    const output = execFileSync(process.execPath, ['src/cli.mjs', group, help, '--store', process.execPath], { encoding: 'utf8' });
    assert.match(output, /^Usage:/);
  }
});

test('CLI preserves an empty patient value before --demo', () => {
  const stdout = execFileSync(process.execPath, [
    'src/cli.mjs', 'brief', '--patient', '', '--demo', '--json', '--store', devNull,
  ], { encoding: 'utf8' });
  const brief = JSON.parse(stdout);
  assert.equal(brief.demo, true);
  assert.ok(brief.scope.totalMatchingRecords > 0);
});

test('CLI records list and show honor --demo independently of the local store', () => {
  const args = ['--demo', '--json', '--store', devNull];
  const listed = JSON.parse(execFileSync(process.execPath, ['src/cli.mjs', 'records', 'list', ...args]));
  assert.ok(listed.length > 0);
  const [first] = listed;
  const shown = JSON.parse(execFileSync(process.execPath, ['src/cli.mjs', 'records', 'show', '--id', first.id, ...args]));
  assert.equal(shown.id, first.id);
  assert.equal(shown.patient.label, 'Synthetic Demo Patient');
});

test('CLI brief --json-summary prints only metadata without an output file', () => {
  for (const format of ['md', 'json']) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [
      'src/cli.mjs', 'brief', '--demo', '--format', format, '--json-summary',
    ], { encoding: 'utf8' });
    assert.equal(status, 0);
    assert.equal(stderr, '');
    const { format: summaryFormat, outputPath, ...counts } = JSON.parse(stdout);
    assert.equal(summaryFormat, format);
    assert.equal(outputPath, '');
    assert.deepEqual(Object.keys(counts).sort(), [
      'labTrendCount', 'medicationCount', 'questionCount', 'recordCount', 'visitCount',
    ]);
    assert.ok(Object.values(counts).every((count) => Number.isInteger(count) && count > 0));
  }
});

test('CLI export inspect rejects --json-summary without printing the file name or record titles', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-inspect-summary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'Synthetic Patient.jsonl');
  await writeFile(file, JSON.stringify({ type: 'record', title: 'Synthetic clinical title' }));
  for (const flags of [[], ['--json']]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [
      'src/cli.mjs', 'export', 'inspect', file, ...flags, '--json-summary',
    ], { encoding: 'utf8' });
    assert.equal(status, 1);
    assert.equal(stdout, '');
    assert.equal(stderr.trim(), '--json-summary is supported by brief, export markdown, and export jsonl.');
  }
});

test('CLI sync parses value-bearing options as sync options without ambient CDP', async () => {
  const profileDir = await mkdtemp(path.join(tmpdir(), 'mychart-cli-no-session-'));
  await assert.rejects(
    () => main(['sync', '--profile', profileDir, '--switch-patient', 'Demo Child', '--seed-url', 'https://example.test/mychart/app/test-results/details?eorderid=1', '--max-pages', '1']),
    /Could not read foliofen-cli live harness session/,
  );
});

test('CLI sync rejects invalid budgets and categories before opening a browser session', async () => {
  await assert.rejects(() => main(['sync', '--max-pages', '0']), /--max-pages must be a positive number/);
  await assert.rejects(() => main(['sync', '--max-broad-pages', 'NaN']), /--max-broad-pages must be a positive number/);
  await assert.rejects(() => main(['sync', '--categories', 'billing']), /Unsupported sync categories/);
});

test('browser ensure detaches a launched browser process for one-shot exit', () => {
  let processUnrefCount = 0;
  let streamUnrefCount = 0;
  const stream = {
    unref() {
      streamUnrefCount += 1;
    },
  };
  const processHandle = {
    stdio: [stream, null, stream],
    unref() {
      processUnrefCount += 1;
    },
  };

  detachLaunchedBrowserForOneShot({
    browser: {
      process() {
        return processHandle;
      },
    },
  });

  assert.equal(processUnrefCount, 1);
  assert.equal(streamUnrefCount, 2);
});

test('browser ensure detach helper tolerates an existing browser session', () => {
  assert.doesNotThrow(() => detachLaunchedBrowserForOneShot(null));
});

test('CLI export emits safe JSON summary and protects state without scoped freshness', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mychart-cli-export-'));
  const storePath = path.join(dir, 'store.json');
  const outputDir = path.join(dir, 'exports');
  const pullStatePath = path.join(outputDir, '.last-pull-state.json');
  const identifyingOutputPath = path.join(outputDir, 'Demo Child records.jsonl');
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(storePath, `${JSON.stringify({
    version: 1,
    updatedAt: '2026-06-10T12:00:00.000Z',
    records: [{
      id: 'lab-1',
      patient: { key: 'demo-child', label: 'Demo Child' },
      category: 'test-results',
      recordType: 'test-result',
      title: 'CBC',
      date: '2026-06-10',
      rawText: 'White Blood Cells\nYour value is 7.2 K/uL',
      sourceUrl: 'https://mychart.example.test/results/1',
    }],
    indexCards: [{
      id: 'lab-1',
      patient: { key: 'demo-child', label: 'Demo Child' },
      category: 'test-results',
      recordType: 'test-result',
      title: 'CBC',
      date: '2026-06-10',
      snippet: 'White Blood Cells',
      sourceUrl: 'https://mychart.example.test/results/1',
    }],
    syncMetadata: { lastDeepSyncAt: '2026-06-10T10:00:00.000Z' },
  }, null, 2)}\n`, 'utf8');

  let output = '';
  const originalLog = console.log;
  console.log = (chunk) => {
    output += `${chunk}\n`;
  };
  try {
    await main([
      'export',
      'jsonl',
      '--store',
      storePath,
      '--since-last-pull',
      '--pull-state',
      pullStatePath,
      '--output',
      identifyingOutputPath,
      '--patient-label-exact',
      'Demo Child',
      '--json-summary',
    ]);
  } finally {
    console.log = originalLog;
  }

  const summary = JSON.parse(output);
  assert.equal(summary.recordCount, 1);
  assert.equal(summary.chunkCount, 1);
  assert.equal(summary.outputPath, '[private output path]');
  assert.equal(summary.pullState.updated, false);
  assert.equal(summary.pullState.reason, 'freshness-unsafe');
  assert.equal(JSON.stringify(summary).includes('White Blood Cells'), false);
  assert.equal(JSON.stringify(summary).includes('Demo Child'), false);
  assert.equal(JSON.stringify(summary).includes(identifyingOutputPath), false);

  const exportText = await readFile(identifyingOutputPath, 'utf8');
  assert.match(exportText, /"type":"manifest"/);
  await assert.rejects(() => readFile(pullStatePath, 'utf8'), /ENOENT/);
});

test('CLI demo prints GitHub star hint only when stdout is an interactive TTY', async () => {
  const prevTTY = process.stdout.isTTY;
  const originalWrite = process.stdout.write;
  const runDemo = async (ttyValue) => {
    let out = '';
    Object.defineProperty(process.stdout, 'isTTY', { value: ttyValue, configurable: true });
    process.stdout.write = (chunk) => {
      out += chunk;
      return true;
    };
    await main(['demo']);
    return out;
  };
  try {
    const pipedOut = await runDemo(false);
    assert.doesNotMatch(pipedOut, /Star on GitHub:/);
    const ttyOut = await runDemo(true);
    assert.match(ttyOut, /Star on GitHub: https:\/\/github\.com\/lifan-builds\/foliofen-cli/);
  } finally {
    Object.defineProperty(process.stdout, 'isTTY', { value: prevTTY, configurable: true });
    process.stdout.write = originalWrite;
  }
});
