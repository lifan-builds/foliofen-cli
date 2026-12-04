// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { main } from '../src/cli.mjs';
import { buildAgentJsonlExport } from '../src/core/agent-jsonl-export.js';
import {
  buildClinicalBrief,
  extractLabTrends,
  formatClinicalBriefMarkdown,
} from '../src/core/clinical-brief.js';
import { buildSyntheticClinicalDemoStore } from '../src/core/demo.js';
import { buildMarkdownExportDownload } from '../src/core/markdown-export.js';
import {
  parseAgentJsonlRecords,
  readLocalClinicalRecords,
} from '../src/core/record-exports.js';

test('buildClinicalBrief computes longitudinal lab trends, medications, visits, and prep questions in demo mode', async () => {
  const brief = await buildClinicalBrief({ demo: true });

  assert.equal(brief.demo, true);
  assert.equal(brief.scope.sourceFormat, 'synthetic-demo');
  assert.equal(brief.scope.totalMatchingRecords, 8);
  assert.deepEqual(brief.scope.clinicalDateRange, {
    startDate: '2025-07-10',
    endDate: '2026-01-15',
  });

  const a1c = brief.labTrends.find((t) => t.analyte === 'Hemoglobin A1c');
  assert.ok(a1c);
  assert.equal(a1c.observationCount, 3);
  assert.equal(a1c.latest.value, '5.8');
  assert.equal(a1c.previous.value, '6.1');
  assert.equal(a1c.first.value, '6.4');
  assert.equal(a1c.deltaFromPrevious, -0.3);
  assert.equal(a1c.deltaFromFirst, -0.6);
  assert.equal(a1c.direction, 'falling');
  assert.equal(a1c.arrow, '↓');
  assert.equal(a1c.outOfRange, true);
  assert.equal(a1c.latest.flag, 'High');

  const tsh = brief.labTrends.find((t) => t.analyte === 'TSH');
  assert.ok(tsh);
  assert.equal(tsh.observationCount, 2);
  assert.equal(tsh.deltaFromPrevious, 2.8);
  assert.equal(tsh.direction, 'rising');
  assert.equal(tsh.newlyOutOfRange, true);

  const ldl = brief.labTrends.find((t) => t.analyte === 'LDL Cholesterol');
  assert.ok(ldl);
  assert.equal(ldl.observationCount, 3);
  assert.equal(ldl.deltaFromPrevious, -24);
  assert.equal(ldl.outOfRange, false);
  assert.equal(ldl.normalizedFromPrior, true);

  const potassium = brief.labTrends.find((t) => t.analyte === 'Potassium');
  assert.ok(potassium);
  assert.equal(potassium.deltaFromPrevious, 0);
  assert.equal(potassium.direction, 'stable');

  assert.equal(brief.medications.length, 2);
  assert.ok(brief.medications.some((m) => m.name.includes('Atorvastatin')));
  assert.ok(brief.conditions.some((c) => c.name.includes('Prediabetes')));
  assert.equal(brief.visits.length, 2);
  assert.equal(brief.visits[0].dateIso, '2026-01-14');
  assert.equal(brief.visits[0].clinician, 'Alex Rivera, MD');

  const categories = new Set(brief.visitPrepQuestions.map((q) => q.category));
  assert.ok(categories.has('lab-trend'));
  assert.ok(categories.has('medication'));
  assert.ok(categories.has('visit-followup'));

  const markdown = formatClinicalBriefMarkdown(brief);
  assert.match(markdown, /^# Foliofen Clinical Brief/);
  assert.match(markdown, /\| Hemoglobin A1c \| 5\.8 % \(2026-01-15\) \| 4\.0 - 5\.6 % \| \*\*High\*\* \| 6\.1 % \(2025-10-15\) \| -0\.3 % \| ↓ falling \| 3 \|/);
  assert.match(markdown, /## Active Medications & Conditions/);
  assert.match(markdown, /## Recent Visit Notes Digest/);
  assert.match(markdown, /## Doctor-Visit Prep Questions/);
});

test('extractLabTrends evaluates numeric reference bounds and tabular lab rows when portal omits explicit flags', () => {
  const cards = [
    { id: 'r1', category: 'test-results', title: 'BMP', date: '2026-03-01' },
    { id: 'r2', category: 'test-results', title: 'BMP', date: '2026-06-01' },
  ];
  const recordsById = new Map([
    ['r1', {
      id: 'r1',
      category: 'test-results',
      date: '2026-03-01',
      rawText: [
        'Sodium 147 mmol/L 134 - 144 mmol/L',
        'eGFR',
        'Normal range: >= 60 mL/min',
        'Value 52 mL/min',
      ].join('\n'),
    }],
    ['r2', {
      id: 'r2',
      category: 'test-results',
      date: '2026-06-01',
      rawText: [
        'Sodium 140 mmol/L 134 - 144 mmol/L',
        'Triglycerides',
        'Reference range: < 150 mg/dL',
        'Your value is 185 mg/dL',
      ].join('\n'),
    }],
  ]);

  const trends = extractLabTrends({ cards, recordsById });
  const sodium = trends.find((t) => t.analyte === 'Sodium');
  assert.equal(sodium.first.flag, 'High');
  assert.equal(sodium.first.outOfRange, true);
  assert.equal(sodium.latest.outOfRange, false);
  assert.equal(sodium.normalizedFromPrior, true);
  assert.equal(sodium.deltaFromPrevious, -7);

  const egfr = trends.find((t) => t.analyte === 'eGFR');
  assert.equal(egfr.latest.flag, 'Low');
  assert.equal(egfr.outOfRange, true);

  const trig = trends.find((t) => t.analyte === 'Triglycerides');
  assert.equal(trig.latest.flag, 'High');
  assert.equal(trig.outOfRange, true);
});

test('readLocalClinicalRecords and buildClinicalBrief work identically across JSON store, JSONL export, and Markdown export without mutating disk', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-brief-formats-'));
  const demoStore = buildSyntheticClinicalDemoStore();

  const jsonStorePath = path.join(dir, 'store.json');
  const rawStorePayload = `${JSON.stringify({
    version: 1,
    updatedAt: demoStore.generatedAt,
    records: [
      ...demoStore.records,
      {
        id: 'invalid-visit-shell',
        category: 'visits',
        recordType: 'visit-note',
        title: 'MyChart - Note from Care Team',
        date: '2026-01-15',
        rawText: 'Loading...',
        sourceUrl: 'https://mychart.example.org/mychart/app/visits/note?shell=1',
      },
    ],
    indexCards: demoStore.cards,
    syncMetadata: demoStore.syncMetadata,
  }, null, 2)}\n`;
  await writeFile(jsonStorePath, rawStorePayload, 'utf8');

  const jsonlPath = path.join(dir, 'records.jsonl');
  const jsonlExport = buildAgentJsonlExport({
    generatedAt: demoStore.generatedAt,
    cards: demoStore.cards,
    records: demoStore.records,
    all: true,
    chunkSize: 140,
    chunkOverlap: 30,
  });
  await writeFile(jsonlPath, jsonlExport.content, 'utf8');

  const mdPath = path.join(dir, 'records.md');
  const mdExport = buildMarkdownExportDownload({
    generatedAt: demoStore.generatedAt,
    cards: demoStore.cards,
    records: demoStore.records,
  });
  await writeFile(mdPath, mdExport.content, 'utf8');

  const [jsonBrief, jsonlBrief, mdBrief] = await Promise.all([
    buildClinicalBrief({ storePath: jsonStorePath }),
    buildClinicalBrief({ storePath: jsonlPath }),
    buildClinicalBrief({ storePath: mdPath }),
  ]);

  assert.equal(await readFile(jsonStorePath, 'utf8'), rawStorePayload, 'JSON store must never be mutated by read-only brief');

  const rawParsedJsonl = parseAgentJsonlRecords(jsonlExport.content);
  const originalVisit = demoStore.records.find((r) => r.id === 'synthetic-visit-2026-01-14');
  assert.equal(
    rawParsedJsonl.records.find((r) => r.id === 'synthetic-visit-2026-01-14').clinicalText,
    originalVisit.clinicalText,
    'overlapping JSONL chunks must stitch losslessly byte-for-byte',
  );

  const [reloadedJsonStore, reloadedJsonl] = await Promise.all([
    readLocalClinicalRecords({ storePath: jsonStorePath }),
    readLocalClinicalRecords({ storePath: jsonlPath }),
  ]);
  assert.equal(
    reloadedJsonl.records.find((r) => r.id === 'synthetic-visit-2026-01-14').clinicalText,
    reloadedJsonStore.records.find((r) => r.id === 'synthetic-visit-2026-01-14').clinicalText,
    'normalized JSONL and JSON store visit text must match identically',
  );

  for (const [label, brief, expectedSource] of [
    ['json', jsonBrief, 'json-store'],
    ['jsonl', jsonlBrief, 'jsonl-export'],
    ['md', mdBrief, 'markdown-export'],
  ]) {
    assert.equal(brief.scope.sourceFormat, expectedSource, `${label} sourceFormat`);
    assert.equal(brief.labTrends.length, 4, `${label} labTrends count`);
    assert.equal(brief.medications.length, 2, `${label} medications count`);
    assert.equal(brief.visits.length, 2, `${label} visits count`);
    const a1c = brief.labTrends.find((t) => t.analyte === 'Hemoglobin A1c');
    assert.equal(a1c.deltaFromPrevious, -0.3, `${label} A1c delta`);
  }
});

test('CLI brief supports --days filtering, --format json, private --output files, and option validation', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-cli-brief-'));
  const outputPath = path.join(dir, 'Demo Patient brief.md');

  let jsonStdout = '';
  const origWrite = process.stdout.write;
  process.stdout.write = (chunk) => {
    jsonStdout += chunk;
    return true;
  };
  try {
    await main(['brief', '--demo', '--days', '100', '--format', 'json']);
  } finally {
    process.stdout.write = origWrite;
  }

  const parsed = JSON.parse(jsonStdout);
  assert.equal(parsed.scope.days, 100);
  assert.equal(parsed.scope.startDate, '2025-10-08');
  assert.equal(parsed.scope.endDate, '2026-01-15');
  const a1c = parsed.labTrends.find((t) => t.analyte === 'Hemoglobin A1c');
  assert.equal(a1c.observationCount, 2, 'July 2025 observation is outside 100-day window');

  let summaryLog = '';
  const origLog = console.log;
  console.log = (chunk) => {
    summaryLog += `${chunk}\n`;
  };
  try {
    await main(['brief', '--demo', '--output', outputPath, '--json-summary']);
  } finally {
    console.log = origLog;
  }

  const safeSummary = JSON.parse(summaryLog);
  assert.equal(safeSummary.outputPath, '[private output path]');
  assert.equal(JSON.stringify(safeSummary).includes('Demo Patient'), false);
  const written = await readFile(outputPath, 'utf8');
  assert.match(written, /^# Foliofen Clinical Brief/);
  if (process.platform !== 'win32') {
    assert.equal((await stat(outputPath)).mode & 0o777, 0o600);
  }

  await assert.rejects(() => main(['brief', '--demo', '--format', 'xml']), /Unsupported brief format: xml/);
  await assert.rejects(() => main(['brief', '--demo', '--days', '0']), /--days must be a positive number/);
});

test('buildClinicalBrief handles missing store files without creating directories and extracts embedded note medications', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-brief-missing-'));
  const missingStorePath = path.join(dir, 'nested-never-created', 'store.json');

  const emptyBrief = await buildClinicalBrief({ storePath: missingStorePath });
  assert.equal(emptyBrief.scope.totalMatchingRecords, 0);
  assert.equal(emptyBrief.labTrends.length, 0);
  assert.equal(emptyBrief.visitPrepQuestions.length, 1);
  assert.equal(emptyBrief.visitPrepQuestions[0].category, 'general');
  await assert.rejects(() => stat(path.dirname(missingStorePath)), /ENOENT/);

  const embeddedBrief = await buildClinicalBrief({
    cards: [{ id: 'v1', category: 'visits', recordType: 'visit-note', title: 'Follow-up Note', date: '2026-08-01' }],
    records: [{
      id: 'v1',
      category: 'visits',
      recordType: 'visit-note',
      title: 'Follow-up Note',
      date: '2026-08-01',
      clinicalText: [
        'Progress Note signed by Taylor Kim, MD at 08/01/2026',
        'Active Medications: Lisinopril 10 mg daily; Cholecalciferol 1000 IU daily',
        'Assessment and Plan: Stable blood pressure.',
      ].join('\n'),
    }],
  });
  assert.equal(embeddedBrief.medications.length, 2);
  assert.equal(embeddedBrief.medications[0].source, 'embedded-note');
  assert.match(embeddedBrief.medications[0].name, /Lisinopril/);
});
