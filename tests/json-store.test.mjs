// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readStoredRecords } from '../src/core/record-exports.js';
import { JsonMedicalStore } from '../src/storage/json-store.js';

test('JsonMedicalStore saves extracted pages and persists sync metadata atomically', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'awesome-mychart-store-'));
  const storePath = path.join(dir, 'store.json');
  const store = new JsonMedicalStore({ storePath });
  const result = await store.saveExtractedPage({
    page: { sourceUrl: 'https://example.test/mychart/app/test-results/details?id=1', category: 'test-results', patient: { name: 'Demo Child', label: 'Demo Child' } },
    records: [{ id: 'lab-1', category: 'test-results', recordType: 'test-result', title: 'CBC(Demo Child)', date: '2026-06-09', rawText: 'CBC(Demo Child)\nWhite Blood Cells\nValue11.2High', sourceUrl: 'https://example.test/mychart/app/test-results/details?id=1' }],
  });
  await store.saveSyncMetadata({ lastDeepSyncAt: '2026-06-09T12:00:00.000Z', visitedUrls: { 'https://example.test/mychart/app/test-results/details?id=1': '2026-06-09T12:00:00.000Z' } });
  assert.equal(result.recordCount, 1);
  assert.equal((await store.getAllRecords()).length, 1);
  assert.equal((await store.getIndexCards()).length, 1);
  assert.equal((await store.getSyncMetadata()).lastDeepSyncAt, '2026-06-09T12:00:00.000Z');
  const raw = await readFile(storePath, 'utf8');
  assert.match(raw, /"version": 1/);
  assert.doesNotMatch(raw, /\.tmp/);
});

test('write session batches page merges into bounded atomic checkpoints', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mychart-write-session-'));
  const store = new JsonMedicalStore({ storePath: path.join(dir, 'store.json') });
  const session = await store.openWriteSession({ checkpointPages: 2, checkpointMs: 60000 });
  const extraction = (id) => ({
    page: { sourceUrl: `https://example.test/details?id=${id}`, category: 'test-results' },
    records: [{ id, category: 'test-results', title: id, date: '2026-07-12', rawText: id, sourceUrl: `https://example.test/details?id=${id}` }],
  });
  await session.mergeExtractedPage(extraction('one'));
  assert.equal(await session.checkpointIfDue(), false);
  await session.mergeExtractedPage(extraction('two'));
  assert.equal(await session.checkpointIfDue(), true);
  assert.equal(session.checkpointWrites, 1);
  assert.equal((await store.getAllRecords()).length, 2);
});

test('merge reports source replacement deletions separately from record deltas', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mychart-deletion-reasons-'));
  const store = new JsonMedicalStore({ storePath: path.join(dir, 'store.json') });
  const sourceUrl = 'https://example.test/details?id=replace-me';
  await store.saveExtractedPage({
    page: { sourceUrl, category: 'test-results' },
    records: [{ id: 'old-record', category: 'test-results', recordType: 'test-result', title: 'Old', date: '2026-07-12', rawText: 'old', sourceUrl }],
  });
  const result = await store.saveExtractedPage({
    page: { sourceUrl, category: 'test-results' },
    records: [{ id: 'new-record', category: 'test-results', recordType: 'test-result', title: 'New', date: '2026-07-12', rawText: 'new', sourceUrl }],
  });
  assert.equal(result.deltas.deleted, 1);
  assert.deepEqual(result.deletionReasons, { invalidShell: 0, replacedSource: 1, other: 0 });
});

test('failed later checkpoint leaves the last atomic generation readable', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mychart-checkpoint-recovery-'));
  const storePath = path.join(dir, 'store.json');
  const store = new JsonMedicalStore({ storePath });
  const session = await store.openWriteSession({ checkpointPages: 1, checkpointMs: 60000 });
  const extraction = (id) => ({
    page: { sourceUrl: `https://example.test/details?id=${id}`, category: 'test-results' },
    records: [{ id, category: 'test-results', title: id, date: '2026-07-12', rawText: id, sourceUrl: `https://example.test/details?id=${id}` }],
  });
  await session.mergeExtractedPage(extraction('durable'));
  await session.checkpointIfDue();
  await session.mergeExtractedPage(extraction('unflushed'));
  const originalWriteStore = store.writeStore.bind(store);
  store.writeStore = async () => { throw new Error('simulated checkpoint failure'); };
  await assert.rejects(() => session.checkpoint({ force: true }), /simulated checkpoint failure/);
  store.writeStore = originalWriteStore;
  assert.deepEqual((await store.getAllRecords()).map((record) => record.id), ['durable']);
});

test('existing result-shaped health-summary records normalize before filtering', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mychart-category-migration-'));
  const storePath = path.join(dir, 'store.json');
  await writeFile(storePath, JSON.stringify({
    version: 1,
    records: [{ id: 'lab', category: 'health-summary', recordType: 'lab-result', title: 'Panel', sourceUrl: 'https://mychart.seattlechildrens.org/mychart/app/test-results/details?eorderid=1' }],
    indexCards: [{ id: 'lab', category: 'health-summary', recordType: 'lab-result', title: 'Panel', sourceUrl: 'https://mychart.seattlechildrens.org/mychart/app/test-results/details?eorderid=1' }],
  }));
  const store = new JsonMedicalStore({ storePath });
  assert.equal((await store.getAllRecords())[0].category, 'test-results');
  assert.equal((await store.getIndexCards())[0].category, 'test-results');
});

test('export reads one generation and repairs missing cards only during cleanup', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storePath = path.join(dir, 'store.json');
  const store = new JsonMedicalStore({ storePath });
  const records = [
    { id: 'one', category: 'medications', title: 'Example' },
    { id: 'two', category: 'test-results', title: 'Panel', rawText: 'Value7' },
  ];
  const snapshot = await store.writeStore({ records, syncMetadata: { lastDeepSyncAt: '2026-02-01' } });
  const read = t.mock.method(JsonMedicalStore.prototype, 'readStore');
  const write = t.mock.method(JsonMedicalStore.prototype, 'writeStore');
  const clean = await readStoredRecords({ storePath });
  assert.deepEqual(clean.cards.map((card) => card.id), ['two']);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(write.mock.callCount(), 0);

  const dirty = JSON.stringify({
    ...snapshot, records: [...records, { id: 'shell', category: 'visits', title: 'Notes from Care Team' }],
    indexCards: [{ id: 'orphan' }, { id: 'shell' }],
  });
  await writeFile(storePath, dirty);
  const preview = await readStoredRecords({ storePath, readOnly: true });
  assert.deepEqual(preview.cards.map((card) => card.id), ['one', 'two']);
  assert.equal(await readFile(storePath, 'utf8'), dirty);
  const repaired = await readStoredRecords({ storePath });
  assert.equal(read.mock.callCount(), 3);
  assert.equal(write.mock.callCount(), 1);
  assert.equal(repaired.syncMetadata.lastDeepSyncAt, '2026-02-01');
  assert.deepEqual(repaired.records.map((record) => record.id), ['one', 'two']);
  assert.deepEqual(repaired.cards.map((card) => card.id), ['one', 'two']);
  assert.deepEqual(JSON.parse(await readFile(storePath, 'utf8')).indexCards.map((card) => card.id), ['one', 'two']);
});

test('merge counts repeated IDs against the old store and keeps card order across replacements', () => {
  const store = new JsonMedicalStore({ storePath: 'unused' });
  const sourceUrl = 'https://example.test/app/test-results/details?id=a';
  const original = store.normalizeRecord({ id: 'same', category: 'test-results', rawText: 'Value 1', sourceUrl });
  const state = {
    records: [original, { id: 'stale', sourceUrl }, { id: 'missing', category: 'medications' }],
    indexCards: [{ id: 'orphan' }, store.createIndexCard(original), { id: 'stale' }],
  };
  const result = store.mergeExtractedPage(state, {
    records: [{ ...original, rawText: 'Value 2' }, original, { ...original, id: 'added' }],
  });
  assert.deepEqual(result.deltas, { inserted: 1, updated: 1, unchanged: 1, deleted: 1 });
  assert.deepEqual(state.records.map((record) => record.id), ['same', 'missing', 'added']);
  assert.deepEqual(state.indexCards.map((card) => card.id), ['same', 'missing', 'added']);
  assert.equal(state.records[0].rawText, 'Value 1');
});
