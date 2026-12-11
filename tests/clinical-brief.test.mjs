// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { main } from '../src/cli.mjs';
import { buildAgentJsonlExport } from '../src/core/agent-jsonl-export.js';
import {
  buildClinicalBrief,
  extractConditionsSummary,
  extractLabTrends,
  extractMedicationsSummary,
  formatClinicalBriefMarkdown,
  formatLabTrendsMarkdownTable,
} from '../src/core/clinical-brief.js';
import { canonicalMedicationKey } from '../src/core/clinical-extractors.js';
import { buildSyntheticClinicalDemoStore } from '../src/core/demo.js';
import {
  evaluateLabRange,
  parseLabComponentsFromLines,
  parseLabValueTokens,
} from '../src/core/lab-trends.js';
import { buildMarkdownExportDownload } from '../src/core/markdown-export.js';
import {
  parseAgentJsonlRecords,
  readLocalClinicalRecords,
} from '../src/core/record-exports.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

test('the default brief separates lab histories by patient key, including identical same-day values', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-patient-labs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storePath = path.join(dir, 'store.json');
  const firstPatient = { key: 'demo-one', label: 'Demo Patient' };
  const secondPatient = { key: 'demo-two', label: 'Demo Patient' };
  const records = [
    { id: 'one-prior', patient: firstPatient, date: '2026-03-01', rawText: 'Sodium 140 mmol/L 134 - 144 mmol/L' },
    { id: 'two-only', patient: secondPatient, date: '2026-03-08', rawText: 'Sodium 130 mmol/L 134 - 144 mmol/L' },
    { id: 'one-latest', patient: firstPatient, date: '2026-03-08', rawText: 'Sodium 130 mmol/L 134 - 144 mmol/L' },
  ].map((record) => ({ ...record, category: 'test-results', title: 'Sodium (Demo Patient)' }));
  await writeFile(storePath, JSON.stringify({ records }), 'utf8');
  const cliArgs = [path.join(REPO_ROOT, 'src', 'cli.mjs'), 'brief', '--store', storePath];
  const { stdout: json } = await execFileAsync(process.execPath, [...cliArgs, '--format', 'json']);
  const brief = JSON.parse(json);
  assert.equal(brief.labTrends.length, 2);

  const first = brief.labTrends.find((trend) => trend.patient.key === firstPatient.key);
  const second = brief.labTrends.find((trend) => trend.patient.key === secondPatient.key);
  assert.deepEqual(first.patient, firstPatient);
  assert.deepEqual(first.observations.map((obs) => obs.recordId), ['one-prior', 'one-latest']);
  assert.equal(first.deltaFromPrevious, -10);
  assert.equal(first.newlyOutOfRange, true);
  assert.deepEqual(second.patient, secondPatient);
  assert.deepEqual(second.observations.map((obs) => obs.recordId), ['two-only']);
  assert.equal(second.previous, null);
  assert.equal(second.deltaFromPrevious, null);
  assert.equal(second.newlyOutOfRange, false);

  const { stdout: markdown } = await execFileAsync(process.execPath, cliArgs);
  assert.match(markdown, /^\| Patient \| Analyte \|/m);
  assert.match(markdown, /^\| Demo Patient \(demo-one\) \| Sodium \|.*↓ falling \| 2 \|$/m);
  assert.match(markdown, /^\| Demo Patient \(demo-two\) \| Sodium \|.*— single \| 1 \|$/m);

  const scoped = await buildClinicalBrief({ storePath, patientKey: firstPatient.key });
  assert.match(formatClinicalBriefMarkdown(scoped), /^\| Analyte \| Latest \|/m);
});

test('lab trends use card or record patient labels when keys are missing and keep unidentified results separate', () => {
  const cards = [
    { id: 'first', patient: { label: 'Demo Alpha' } },
    { id: 'second', patient: {} },
    { id: 'other' },
    { id: 'unidentified' },
  ].map((card) => ({ ...card, category: 'test-results', snippet: 'Glucose 90 mg/dL 70 - 99 mg/dL' }));
  const recordsById = new Map([
    ['first', { date: '2026-04-01' }],
    ['second', { date: '2026-04-02', patient: { name: 'Demo Alpha' } }],
    ['other', { date: '2026-04-02', patient: { label: 'Demo Beta' } }],
    ['unidentified', { date: '2026-04-02' }],
  ]);
  const trends = extractLabTrends({ cards, recordsById });
  assert.deepEqual(Object.fromEntries(trends.map((trend) => [
    trend.patient.label,
    trend.observations.map((obs) => obs.recordId),
  ])), {
    'Demo Alpha': ['first', 'second'],
    'Demo Beta': ['other'],
    '': ['unidentified'],
  });
  const table = formatLabTrendsMarkdownTable(trends);
  assert.match(table, /^\| Demo Alpha \| Glucose \|/m);
  assert.match(table, /^\| Demo Beta \| Glucose \|/m);
  assert.match(table, /^\| Unknown \| Glucose \|/m);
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

test('parseLabComponentsFromLines supports Epic Standard range and rejects lines with embedded colons as component names', () => {
  const lines = [
    'Hemoglobin A1c',
    'Standard range: 4.0 - 5.6 %',
    'Comment: Fasting venous draw',
    'Your value is 6.2 %',
    'Ordered by: Alex Rivera, MD',
    'TSH',
    'Std range: 0.40 - 4.50 mIU/L',
    'Your value is 1.95 mIU/L',
  ];

  const components = parseLabComponentsFromLines(lines);
  assert.equal(components.length, 2);
  assert.equal(components[0].name, 'Hemoglobin A1c');
  assert.equal(components[0].referenceRange, '4.0 - 5.6 %');
  assert.equal(components[0].value, '6.2');
  assert.equal(components[0].units, '%');
  assert.equal(components[1].name, 'TSH');
  assert.equal(components[1].referenceRange, '0.40 - 4.50 mIU/L');
  assert.equal(components[1].value, '1.95');

  const trends = extractLabTrends({
    cards: [{ id: 'epic-a1c', category: 'test-results', title: 'A1c Panel', date: '2026-04-01' }],
    recordsById: new Map([['epic-a1c', { id: 'epic-a1c', category: 'test-results', date: '2026-04-01', rawText: lines.join('\n') }]]),
  });
  const a1c = trends.find((t) => t.analyte === 'Hemoglobin A1c');
  assert.ok(a1c, 'Hemoglobin A1c must not be overwritten by Standard range: line');
  assert.equal(a1c.referenceRange, '4.0 - 5.6 %');
  assert.equal(a1c.outOfRange, true);
  assert.equal(a1c.latest.flag, 'High');
});

test('lab parser supports <=/>= comparators, comma thousands, µ/*/leading-digit units, unambiguous range checks, and unit-matched deltas', () => {
  assert.deepEqual(parseLabValueTokens('<= 0.5 mg/L'), {
    comparator: '<=',
    value: '0.5',
    numericValue: 0.5,
    units: 'mg/L',
    flag: '',
  });
  assert.deepEqual(parseLabValueTokens('>= 60 mL/min'), {
    comparator: '>=',
    value: '60',
    numericValue: 60,
    units: 'mL/min',
    flag: '',
  });
  assert.deepEqual(parseLabValueTokens('250,000 /uL'), {
    comparator: '',
    value: '250,000',
    numericValue: 250000,
    units: '/uL',
    flag: '',
  });
  assert.deepEqual(parseLabValueTokens('1,250 pg/mL High'), {
    comparator: '',
    value: '1,250',
    numericValue: 1250,
    units: 'pg/mL',
    flag: 'High',
  });
  assert.deepEqual(parseLabValueTokens('7.2 10*3/uL'), {
    comparator: '',
    value: '7.2',
    numericValue: 7.2,
    units: '10*3/uL',
    flag: '',
  });
  assert.deepEqual(parseLabValueTokens('7.2 K/µL'), {
    comparator: '',
    value: '7.2',
    numericValue: 7.2,
    units: 'K/µL',
    flag: '',
  });

  assert.deepEqual(evaluateLabRange({ numericValue: 5, comparator: '<', referenceRange: '30 - 400 ng/mL' }), { flag: 'Low', outOfRange: true });
  assert.deepEqual(evaluateLabRange({ numericValue: 50, comparator: '<', referenceRange: '30 - 400 ng/mL' }), { flag: '', outOfRange: false });
  assert.deepEqual(evaluateLabRange({ numericValue: 60, comparator: '>=', referenceRange: '>= 60 mL/min' }), { flag: '', outOfRange: false });
  assert.deepEqual(evaluateLabRange({ numericValue: 60, comparator: '<', referenceRange: '>= 60 mL/min' }), { flag: 'Low', outOfRange: true });
  assert.deepEqual(evaluateLabRange({ numericValue: 0.5, comparator: '<=', referenceRange: '< 3.0 mg/L' }), { flag: '', outOfRange: false });
  assert.deepEqual(evaluateLabRange({ numericValue: 400, comparator: '>', referenceRange: '30 - 400 ng/mL' }), { flag: 'High', outOfRange: true });

  const cards = [
    { id: 'lab-1', category: 'test-results', title: 'CBC + Metabolic', date: '2026-01-10' },
    { id: 'lab-2', category: 'test-results', title: 'CBC + Metabolic', date: '2026-04-10' },
  ];
  const recordsById = new Map([
    ['lab-1', {
      id: 'lab-1',
      category: 'test-results',
      date: '2026-01-10',
      rawText: [
        'Platelets 250,000 /uL 150,000 - 450,000 /uL',
        'Vitamin B12 1,250 pg/mL 200 - 900 pg/mL',
        'WBC 7.2 10*3/uL 4.0 - 11.0 10*3/uL',
        'Neutrophils 4.1 K/µL 1.8 - 7.7 K/µL',
        'Ferritin < 5 ng/mL 30 - 400 ng/mL',
        'eGFR >= 60 mL/min >= 60 mL/min',
        'Glucose 100 mg/dL 70 - 99 mg/dL',
      ].join('\n'),
    }],
    ['lab-2', {
      id: 'lab-2',
      category: 'test-results',
      date: '2026-04-10',
      rawText: [
        'Platelets 310,000 /uL 150,000 - 450,000 /uL',
        'WBC 8.5 10*3/µL 4.0 - 11.0 10*3/µL',
        'Glucose 5.5 mmol/L 3.9 - 5.5 mmol/L',
      ].join('\n'),
    }],
  ]);

  const trends = extractLabTrends({ cards, recordsById });

  const platelets = trends.find((t) => t.analyte === 'Platelets');
  assert.equal(platelets.first.numericValue, 250000);
  assert.equal(platelets.latest.numericValue, 310000);
  assert.equal(platelets.deltaFromPrevious, 60000);
  assert.equal(platelets.outOfRange, false);

  const b12 = trends.find((t) => t.analyte === 'Vitamin B12');
  assert.equal(b12.latest.numericValue, 1250);
  assert.equal(b12.latest.flag, 'High');
  assert.equal(b12.outOfRange, true);

  const wbc = trends.find((t) => t.analyte === 'WBC');
  assert.equal(wbc.deltaFromPrevious, 1.3);
  assert.equal(wbc.direction, 'rising');
  assert.equal(wbc.arrow, '↑');

  const neut = trends.find((t) => t.analyte === 'Neutrophils');
  assert.equal(neut.units, 'K/µL');
  assert.equal(neut.outOfRange, false);

  const ferritin = trends.find((t) => t.analyte === 'Ferritin');
  assert.equal(ferritin.latest.value, '<5');
  assert.equal(ferritin.latest.flag, 'Low');
  assert.equal(ferritin.outOfRange, true);

  const egfr = trends.find((t) => t.analyte === 'eGFR');
  assert.equal(egfr.latest.value, '>=60');
  assert.equal(egfr.outOfRange, false);

  const glucose = trends.find((t) => t.analyte === 'Glucose');
  assert.equal(glucose.deltaFromPrevious, null, 'mg/dL vs mmol/L must not compute a bogus numeric delta');
  assert.equal(glucose.deltaFromFirst, null);
  assert.equal(glucose.formattedDelta, '—');
  assert.equal(glucose.direction, 'changed');
  assert.equal(glucose.arrow, '↔');

  const table = formatLabTrendsMarkdownTable([glucose]);
  assert.match(table, /5\.5 mmol\/L \(2026-04-10\)/);
  assert.match(table, /100 mg\/dL \(2026-01-10\)/);
});

test('extractConditionsSummary parses health-summary problem sections only and skips Allergies, Immunizations, and Medications', () => {
  const cards = [
    { id: 'hs-1', category: 'health-summary', title: 'Health Summary', date: '2026-05-01' },
    { id: 'hs-allergies', category: 'health-summary', title: 'Allergies', date: '2026-05-01' },
    { id: 'hs-vax', category: 'health-summary', title: 'Immunizations', date: '2026-05-01' },
  ];
  const recordsById = new Map([
    ['hs-1', {
      id: 'hs-1',
      category: 'health-summary',
      title: 'Health Summary',
      date: '2026-05-01',
      rawText: [
        'Health Summary',
        'Current Health Issues',
        '- Essential hypertension (Noted Jan 5, 2024)',
        '- Mild persistent asthma',
        'Allergies',
        '- Penicillin (Hives)',
        '- Peanuts (Anaphylaxis)',
        'Immunizations',
        '- Influenza vaccine (Oct 2025)',
        'Vaccines',
        '- COVID-19 mRNA vaccine (Sep 2025)',
        'Medications',
        '- Albuterol 90 mcg inhaler',
        '- Lisinopril 10 mg tablet',
        'Active Problems',
        '- Seasonal allergic rhinitis',
      ].join('\n'),
    }],
    ['hs-allergies', {
      id: 'hs-allergies',
      category: 'health-summary',
      title: 'Allergies',
      date: '2026-05-01',
      rawText: 'Allergies\n- Sulfa drugs (Rash)',
    }],
    ['hs-vax', {
      id: 'hs-vax',
      category: 'health-summary',
      title: 'Immunizations',
      date: '2026-05-01',
      rawText: 'Immunizations\n- Tdap booster (2023)',
    }],
  ]);

  const conditions = extractConditionsSummary({ cards, recordsById });
  const names = conditions.map((c) => c.name);
  assert.deepEqual(names, [
    'Essential hypertension (Noted Jan 5, 2024)',
    'Mild persistent asthma',
    'Seasonal allergic rhinitis',
  ]);
});

test('extractMedicationsSummary avoids resurrecting discontinued meds via note fallback or dose/form differences', () => {
  assert.equal(canonicalMedicationKey('Atorvastatin 20 MG Oral Tablet'), 'atorvastatin');
  assert.equal(canonicalMedicationKey('Atorvastatin 40 mg daily'), 'atorvastatin');
  assert.equal(canonicalMedicationKey('Metformin HCl 500 MG Extended-Release Tablet'), 'metformin');
  assert.equal(canonicalMedicationKey('Metformin ER 1000 mg twice daily'), 'metformin');

  const cards = [
    { id: 'med-disc', category: 'medications', title: 'Atorvastatin 20 MG Oral Tablet', date: '2026-02-01' },
    { id: 'med-old-active', category: 'medications', title: 'Atorvastatin 10 mg oral tablet', date: '2025-06-01' },
    { id: 'visit-1', category: 'visits', title: 'Clinic Note', date: '2025-11-01' },
  ];
  const recordsById = new Map([
    ['med-disc', {
      id: 'med-disc',
      category: 'medications',
      title: 'Atorvastatin 20 MG Oral Tablet',
      date: '2026-02-01',
      rawText: 'Atorvastatin 20 MG Oral Tablet\nCommonly known as: Lipitor\nDiscontinued Feb 1, 2026 due to myalgia.',
    }],
    ['med-old-active', {
      id: 'med-old-active',
      category: 'medications',
      title: 'Atorvastatin 10 mg oral tablet',
      date: '2025-06-01',
      rawText: 'Atorvastatin 10 mg oral tablet\nTake 1 tablet by mouth daily.',
    }],
    ['visit-1', {
      id: 'visit-1',
      category: 'visits',
      title: 'Clinic Note',
      date: '2025-11-01',
      clinicalText: 'Active Medications: Atorvastatin 20 mg daily; Lipitor 20 mg daily; Lisinopril 10 mg daily',
    }],
  ]);

  const activeOnlyMeds = extractMedicationsSummary({ cards, recordsById, activeOnly: true });
  assert.deepEqual(activeOnlyMeds, [], 'must not resurrect discontinued meds or fall back to visits when medications records exist');

  const allMeds = extractMedicationsSummary({ cards, recordsById, activeOnly: false });
  assert.equal(allMeds.length, 1);
  assert.equal(allMeds[0].status, 'discontinued');
  assert.equal(allMeds[0].recordId, 'med-disc');
});

test('demo --days date range is UTC-deterministic across UTC+12..+14 timezones', async () => {
  for (const tz of ['Pacific/Kiritimati', 'Pacific/Auckland', 'Pacific/Fiji']) {
    const { stdout } = await execFileAsync(
      process.execPath,
      [path.join(REPO_ROOT, 'src', 'cli.mjs'), 'brief', '--demo', '--days', '100', '--format', 'json'],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, TZ: tz },
      },
    );
    const brief = JSON.parse(stdout);
    assert.equal(brief.scope.startDate, '2025-10-08', `startDate under ${tz}`);
    assert.equal(brief.scope.endDate, '2026-01-15', `endDate under ${tz}`);
  }
});
