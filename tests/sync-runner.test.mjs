// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  applyAttachmentsToExtraction,
  buildDownloadUrl,
  isExternalScanExtraction,
} from '../src/browser/document-attachments.js';
import {
  buildPriorityDetailCoverage,
  classifyDiscoveryEvidence,
  enrichVisitNoteFromHeader,
  getSyncSkipReason,
  openVisitClinicalNotesIfPresent,
  runPuppeteerDeepSync,
  shouldInspectVisitFrame,
  isSameOriginFrame,
} from '../src/browser/sync-runner.js';

test('visit-frame filtering skips browser utility frames but keeps blank and clinical frames', () => {
  assert.equal(shouldInspectVisitFrame('https://mychart.example.test/keepalive'), false);
  assert.equal(shouldInspectVisitFrame('https://mychart.example.test/Authentication/Login'), false);
  assert.equal(shouldInspectVisitFrame('about:blank'), true);
  assert.equal(shouldInspectVisitFrame('https://mychart.example.test/app/visits/note'), true);
  assert.equal(isSameOriginFrame('https://mychart.example.test/app/visits/note', 'https://mychart.example.test'), true);
  assert.equal(isSameOriginFrame('https://third-party.example.test/frame', 'https://mychart.example.test'), false);
  assert.equal(isSameOriginFrame('about:blank', 'https://mychart.example.test'), true);
});

test('discovery evidence distinguishes explicit empty/all-covered links from malformed pages', () => {
  assert.equal(classifyDiscoveryEvidence({ records: [] }, { admissibleCount: 2 }), 'classified');
  assert.equal(classifyDiscoveryEvidence({ records: [], page: { debug: { explicitEmptyState: true } } }), 'explicit-empty');
  assert.equal(classifyDiscoveryEvidence({ records: [], page: { debug: { explicitEmptyState: false } } }), 'malformed');
});

test('routine sync revisits marked discovery targets even when URL was visited', () => {
  const visitedUrls = {
    'https://mychart.example.test/MyChart/Visits': '2026-06-10T00:00:00.000Z',
  };

  assert.equal(
    getSyncSkipReason({
      url: 'https://mychart.example.test/MyChart/Visits',
      category: 'visits',
      refreshOnIncremental: true,
    }, { visitedUrls }),
    '',
  );
});

test('routine sync still skips already visited detail targets', () => {
  const visitedUrls = {
    'https://mychart.example.test/MyChart/app/visits/note?csn=1&hnoID=2': '2026-06-10T00:00:00.000Z',
  };

  assert.equal(
    getSyncSkipReason({
      url: 'https://mychart.example.test/MyChart/app/visits/note?csn=1&hnoID=2',
      category: 'visits',
    }, { visitedUrls }),
    'visited',
  );
});

test('routine sync revisits already visited priority details missing stored records', () => {
  const visitedUrls = {
    'https://mychart.example.test/MyChart/app/visits/note?csn=1&hnoID=2': '2026-06-10T00:00:00.000Z',
  };

  assert.equal(
    getSyncSkipReason({
      url: 'https://mychart.example.test/MyChart/app/visits/note?csn=1&hnoID=2',
      category: 'visits',
      priorityDetail: true,
      hasStoredRecord: false,
    }, { visitedUrls }),
    '',
  );
});

test('routine sync skips already covered priority details', () => {
  const visitedUrls = {
    'https://mychart.example.test/MyChart/app/visits/note?csn=1&hnoID=2': '2026-06-10T00:00:00.000Z',
  };

  assert.equal(
    getSyncSkipReason({
      url: 'https://mychart.example.test/MyChart/app/visits/note?csn=1&hnoID=2',
      category: 'visits',
      priorityDetail: true,
      hasStoredRecord: true,
    }, { visitedUrls }),
    'covered',
  );
});

test('routine sync explains covered and visited target skips', () => {
  assert.equal(getSyncSkipReason({
    url: 'https://mychart.example.test/result?id=1',
    priorityDetail: true,
    hasStoredRecord: true,
  }), 'covered');
  assert.equal(getSyncSkipReason({
    url: 'https://mychart.example.test/discovery',
  }, { visitedUrls: { 'https://mychart.example.test/discovery': '2026-10-13T00:00:00.000Z' } }), 'visited');
  assert.equal(getSyncSkipReason({
    url: 'https://mychart.example.test/result?id=1',
    priorityDetail: true,
    hasStoredRecord: true,
  }, { force: true }), '');
});

test('patient-scoped canonical coverage skips an equivalent unvisited URL variant', () => {
  assert.equal(
    getSyncSkipReason({
      url: 'https://mychart.example.test/MyChart/app/test-results/details?pageMode=2&eorderid=1',
      category: 'test-results',
      priorityDetail: true,
      hasStoredRecord: true,
    }, { visitedUrls: {} }),
    'covered',
  );
});

test('visit note coverage matches equivalent note routes by hno identifiers', () => {
  const coverage = buildPriorityDetailCoverage([{
    category: 'visits',
    recordType: 'visit-note',
    title: 'Consulting Provider Notes',
    rawText: 'Assessment: synthetic clinical narrative with follow-up instructions. '.repeat(4),
    sourceUrl: 'https://mychart.example.test/MyChart/app/visit-notes/note?csn=abc&hnoID=note-1&hnoDAT=date-1',
  }]);

  assert.equal(
    coverage.has('visits|abc|note-1|date-1'),
    true,
  );
});

test('visit note coverage ignores generic visit-note shells', () => {
  const coverage = buildPriorityDetailCoverage([{
    category: 'visits',
    recordType: 'visit-note',
    title: 'Chief Complaint:',
    sourceUrl: 'https://mychart.example.test/MyChart/app/visits/note?csn=abc&hnoID=note-1&hnoDAT=date-1',
  }]);

  assert.equal(
    coverage.has('visits|abc|note-1|date-1'),
    false,
  );
});

test('example portal note detail header fixes generic visit note title and date', () => {
  const record = enrichVisitNoteFromHeader({
    id: 'patient:visits:06/08/26:abc123',
    category: 'visits',
    recordType: 'visit-note',
    title: 'Visit',
    date: '06/08/26',
    rawText: 'Visit body',
  }, [
    'Notes from Care Team',
    'Consulting Provider Notes(Demo Child)',
    'Signed Jun 9, 2026',
  ].join('\n'));

  assert.equal(record.title, 'Consulting Provider Notes');
  assert.equal(record.date, 'Jun 9, 2026');
  assert.equal(record.id, 'patient:visits:Jun 9, 2026:abc123');
});

test('example portal note detail header preserves specific extracted note titles', () => {
  const record = enrichVisitNoteFromHeader({
    id: 'patient:visits:Jun 10, 2026:abc123',
    category: 'visits',
    recordType: 'visit-note',
    title: 'PEDIATRIC GENERAL SURGERY PROGRESS NOTE',
    date: '06/10/26',
    rawText: 'Visit body',
  }, [
    'Notes from Care Team',
    'Daily Progress Note(Demo Child)',
    'Signed Jun 10, 2026',
  ].join('\n'));

  assert.equal(record.title, 'PEDIATRIC GENERAL SURGERY PROGRESS NOTE');
  assert.equal(record.date, '06/10/26');
});

test('example portal note detail header fixes History and Physical note shells', () => {
  const record = enrichVisitNoteFromHeader({
    id: 'patient:visits:5/07/26:abc123',
    category: 'visits',
    recordType: 'visit-note',
    title: 'Hospital course in brief:',
    date: '5/07/26',
    rawText: 'Visit body',
  }, [
    'Notes from Care Team',
    'History and Physical(Demo Child)',
    'Signed Jun 7, 2026',
  ].join('\n'));

  assert.equal(record.title, 'History and Physical');
  assert.equal(record.date, 'Jun 7, 2026');
  assert.equal(record.id, 'patient:visits:Jun 7, 2026:abc123');
});

test('forced sync revisits all targets', () => {
  const visitedUrls = {
    'https://mychart.example.test/MyChart/app/test-results/details?pageMode=1&eorderid=abc': '2026-06-10T00:00:00.000Z',
  };

  assert.equal(
    getSyncSkipReason({
      url: 'https://mychart.example.test/MyChart/app/test-results/details?pageMode=1&eorderid=abc',
      category: 'test-results',
    }, { visitedUrls, force: true }),
    '',
  );
});

test('test-result priority coverage treats external scans without attachments as incomplete', () => {
  const sourceUrl = 'https://mychart.example.test/MyChart/app/test-results/details?pageMode=1&eorderid=abc';
  const missingAttachmentCoverage = buildPriorityDetailCoverage([{
    category: 'test-results',
    title: 'LABS - EXTERNAL SCAN',
    rawText: 'LABS - EXTERNAL SCAN\nScan 1',
    sourceUrl,
  }]);
  const downloadedAttachmentCoverage = buildPriorityDetailCoverage([{
    category: 'test-results',
    title: 'LABS - EXTERNAL SCAN',
    rawText: 'LABS - EXTERNAL SCAN\nScan 1',
    sourceUrl,
    documentAttachments: [{ status: 'downloaded', filePath: '/tmp/scan.pdf' }],
  }]);

  assert.equal(missingAttachmentCoverage.has(sourceUrl), false);
  assert.equal(downloadedAttachmentCoverage.has(sourceUrl), true);
});

test('external scan detection identifies scan-only test result details', () => {
  assert.equal(isExternalScanExtraction({
    page: { category: 'test-results', title: 'LABS - EXTERNAL SCAN' },
    records: [{
      title: 'LABS - EXTERNAL SCAN',
      rawText: 'LABS - EXTERNAL SCAN\nOrdered by an unspecified provider.\nScan 1',
    }],
  }), true);

  assert.equal(isExternalScanExtraction({
    page: { category: 'test-results', title: 'CBC' },
    records: [{ rawText: 'White Blood Cells\nYour value is 7.2' }],
  }), false);
});

test('external scan attachments are appended to stored record text', () => {
  const extraction = applyAttachmentsToExtraction({
    page: { category: 'test-results', sourceUrl: 'https://example.test/detail' },
    records: [{
      id: 'scan-1',
      category: 'test-results',
      title: 'LABS - EXTERNAL SCAN',
      rawText: 'LABS - EXTERNAL SCAN\nScan 1',
      summary: 'LABS - EXTERNAL SCAN',
    }],
    indexCards: [{ id: 'scan-1', snippet: 'LABS - EXTERNAL SCAN' }],
  }, [{
    label: 'Scan 1',
    status: 'downloaded',
    displayName: 'Scan - LABS - EXTERNAL SCAN - Jun 1, 2026',
    fileDescription: 'GENE DX; 05/14/2026',
    mimeType: 'application/pdf',
    filePath: '/tmp/scan.pdf',
    byteLength: 123,
    sha256: 'abc',
    textExtraction: {
      status: 'extracted',
      method: 'pypdf',
      pageCount: 4,
      textLength: 32,
      text: 'Result: Negative\nNo pathogenic variants.',
      ocrStatus: 'unavailable',
      ocrMethod: 'vision',
      ocrError: 'macOS Vision OCR is only available on darwin.',
    },
  }]);

  assert.match(extraction.records[0].rawText, /Downloaded Attachments/);
  assert.match(extraction.records[0].rawText, /GENE DX; 05\/14\/2026/);
  assert.match(extraction.records[0].rawText, /Result: Negative/);
  assert.match(extraction.records[0].rawText, /OCR fallback: unavailable \(vision\)/);
  assert.equal(extraction.records[0].documentAttachments[0].textExtraction.textLength, 32);
  assert.equal(extraction.page.attachments[0].textExtraction.textLength, 32);
  assert.equal(extraction.page.attachments[0].textExtraction.ocrMethod, 'vision');
});

test('document download URL is built from Epic details metadata', () => {
  const url = buildDownloadUrl({
    dcsId: 'abc',
    displayName: 'Scan - LABS - EXTERNAL SCAN - Jun 1, 2026',
    dcsExt: 'PDF',
  }, 'https://mychart.example.test/mychart/app/test-results/details');

  assert.equal(
    url,
    'https://mychart.example.test/mychart/Documents/ViewDocument/DownloadOrStream?dcsid=abc&displayName=Scan+-+LABS+-+EXTERNAL+SCAN+-+Jun+1%2C+2026&dcsExt=PDF',
  );
});

test('discharge and operation headers override historical dates inside note bodies', () => {
  for (const title of ['Discharge Summary', 'Operation Note']) {
    const record = enrichVisitNoteFromHeader({ id: 'demo:visits:01/01/2020:x', recordType: 'visit-note', title: 'Hospital Course:', date: '01/01/2020', rawText: 'Historical admission followed by current procedure.' }, `${title}\nSigned Apr 13, 2026`);
    assert.equal(record.date, 'Apr 13, 2026');
    assert.equal(record.title, title);
  }
});


test('encounter date replaces a historical date in a generic embedded note', () => {
  const record = enrichVisitNoteFromHeader({
    id: 'demo:visits:1/2/2020:x', recordType: 'visit',
    title: 'Chief Complaint', date: '1/2/2020', rawText: 'Past surgical history: 1/2/2020. Assessment/Plan: follow up.',
  }, 'Appointment - Apr 19, 2026(Demo Child)\nNotes from Care Team');
  assert.equal(record.date, 'Apr 19, 2026');
  assert.equal(record.title, 'Appointment - Apr 19, 2026(Demo Child)');
  assert.ok(record.id.includes(':Apr 19, 2026:'));
  const signed = enrichVisitNoteFromHeader({...record, title: 'Chief Complaint'}, 'Appointment - Apr 19, 2026(Demo Child)\nProgress Notes\nSigned Apr 20, 2026');
  assert.equal(signed.date, 'Apr 20, 2026');
});

test('openVisitClinicalNotesIfPresent returns false when no clinical notes control exists', async () => {
  const page = {
    async evaluate(fn) {
      const original = globalThis.document;
      globalThis.document = {
        querySelectorAll: () => [{
          innerText: 'View After Visit Summary',
          textContent: 'View After Visit Summary',
          getAttribute: () => '',
        }],
      };
      try { return fn(); } finally { globalThis.document = original; }
    },
    waitForNavigation: async () => { throw new Error('should not wait for navigation'); },
    waitForFunction: async () => { throw new Error('should not wait for route'); },
    waitForNetworkIdle: async () => { throw new Error('should not wait for idle'); },
  };
  assert.equal(await openVisitClinicalNotesIfPresent(page), false);
});

test('openVisitClinicalNotesIfPresent clicks clinical notes control and returns true when present', async () => {
  let scrolled = false;
  let clicked = false;
  let waited = false;
  const page = {
    async evaluate(fn) {
      const original = globalThis.document;
      globalThis.document = {
        querySelectorAll: () => [{
          innerText: 'View clinical notes',
          textContent: 'View clinical notes',
          getAttribute: () => '',
          scrollIntoView: () => { scrolled = true; },
          click: () => { clicked = true; },
        }],
      };
      try { return fn(); } finally { globalThis.document = original; }
    },
    waitForNavigation: async () => { waited = true; },
    waitForFunction: async () => true,
    waitForNetworkIdle: async () => {},
  };
  assert.equal(await openVisitClinicalNotesIfPresent(page), true);
  assert.equal(scrolled, true);
  assert.equal(clicked, true);
  assert.equal(waited, true);
});

test('openVisitClinicalNotesIfPresent propagates rejected DOM evaluation instead of returning false', async () => {
  const page = {
    evaluate: async () => { throw new Error('Execution context was destroyed'); },
  };
  await assert.rejects(openVisitClinicalNotesIfPresent(page), /Execution context was destroyed/);
});

function createSyntheticVisitSyncBrowser({ rejectNotesEval = false } = {}) {
  const listUrl = 'https://mychart.example.test/MyChart/visits';
  const detailUrl = 'https://mychart.example.test/MyChart/app/visits/note?csn=demo1&hnoID=note-1&hnoDAT=2026-06-10';
  let currentUrl = 'https://mychart.example.test/MyChart/Home';
  let detailExtractCount = 0;
  const mainFrame = {};
  const page = {
    url: () => currentUrl,
    setDefaultTimeout: () => {},
    bringToFront: async () => {},
    frames: () => [mainFrame],
    mainFrame: () => mainFrame,
    goto: async (nextUrl) => { currentUrl = nextUrl; },
    $$eval: async () => [],
    waitForNavigation: async () => {},
    waitForFunction: async () => true,
    waitForNetworkIdle: async () => {},
    async evaluate(fn) {
      const source = String(fn);
      if (source.includes('hasCredentialFields')) {
        return { url: currentUrl, loginVisible: false, needsMfa: false, loggedIn: true, hasCredentialFields: false };
      }
      if (source.includes('Boolean(globalThis.MyChartExtractorCore)')) return true;
      if (source.includes('getDeepSyncTargets')) {
        return [{ category: 'visits', label: 'Visits', url: listUrl }];
      }
      if (source.includes('load more past visits')) return false;
      if (source.includes('view clinical notes')) {
        if (rejectNotesEval) {
          throw new Error('Execution context was destroyed at https://mychart.example.test/MyChart/app/visits/note?csn=secret-csn&hnoID=secret-hno');
        }
        const original = globalThis.document;
        globalThis.document = { querySelectorAll: () => [] };
        try { return fn(); } finally { globalThis.document = original; }
      }
      if (source.includes('extractRecordsFromDocument')) {
        if (currentUrl === listUrl) {
          return {
            extraction: {
              page: { category: 'visits', sourceUrl: listUrl, title: 'Visits', debug: {} },
              records: [],
              indexCards: [],
              links: [{ text: 'Visit note', href: detailUrl }],
            },
            noteHeader: '',
          };
        }
        detailExtractCount += 1;
        const body = 'Progress Note Signed Jun 10, 2026. Assessment and Plan: synthetic follow-up narrative for unit test coverage. '.repeat(6);
        const record = {
          id: 'demo:visits:2026-06-10:note-1',
          category: 'visits',
          recordType: 'visit-note',
          title: 'Progress Note by Dr. Demo',
          date: 'Jun 10, 2026',
          summary: 'Synthetic follow-up visit.',
          rawText: body,
          sourceUrl: detailUrl,
          extractedAt: '2026-06-10T00:00:00.000Z',
        };
        return {
          extraction: {
            page: { category: 'visits', sourceUrl: detailUrl, title: record.title, debug: {} },
            records: [record],
            indexCards: [{
              id: record.id,
              category: record.category,
              recordType: record.recordType,
              title: record.title,
              date: record.date,
              snippet: record.summary,
              sourceUrl: detailUrl,
              extractedAt: record.extractedAt,
            }],
            links: [],
          },
          noteHeader: '',
        };
      }
      throw new Error(`Unexpected page.evaluate call: ${source.slice(0, 80)}`);
    },
  };
  return {
    browser: { pages: async () => [page] },
    listUrl,
    detailUrl,
    getDetailExtractCount: () => detailExtractCount,
  };
}

test('runPuppeteerDeepSync completes and checkpoints a visit cleanly when clinical notes control is legitimately absent', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'foliofen-sync-runner-'));
  const storePath = path.join(dir, 'store.json');
  try {
    const fixture = createSyntheticVisitSyncBrowser({ rejectNotesEval: false });
    const status = await runPuppeteerDeepSync({
      browser: fixture.browser,
      categories: ['visits'],
      storePath,
    });
    assert.equal(status.status, 'success');
    assert.equal(status.success, true);
    assert.equal(status.freshnessSafe, true);
    assert.equal(status.categoryCompletion.visits, 'completed');
    assert.equal(status.errors.length, 0);
    assert.equal(fixture.getDetailExtractCount(), 1);

    const persisted = JSON.parse(await readFile(storePath, 'utf8'));
    assert.equal(persisted.records.length, 1);
    assert.ok(persisted.syncMetadata.visitedUrls[fixture.detailUrl]);
    assert.equal(Object.keys(persisted.syncMetadata.canonicalCoverage).length, 1);
    assert.ok(persisted.syncMetadata.lastDeepSyncAt);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('runPuppeteerDeepSync marks visit incomplete without checkpointing or leaking URLs when notes DOM evaluation rejects', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'foliofen-sync-runner-'));
  const storePath = path.join(dir, 'store.json');
  try {
    const fixture = createSyntheticVisitSyncBrowser({ rejectNotesEval: true });
    const status = await runPuppeteerDeepSync({
      browser: fixture.browser,
      categories: ['visits'],
      storePath,
    });
    assert.equal(status.status, 'incomplete');
    assert.equal(status.success, false);
    assert.equal(status.freshnessSafe, false);
    assert.equal(status.categoryCompletion.visits, 'required_error');
    assert.equal(status.errors.length, 1);
    assert.equal(status.errors[0].stage, 'page');
    assert.equal(status.errors[0].category, 'visits');
    assert.equal(status.errors[0].reason, 'Execution context was destroyed at [url]');
    assert.equal(fixture.getDetailExtractCount(), 0);

    const rawStore = await readFile(storePath, 'utf8');
    assert.doesNotMatch(rawStore, /secret-csn|secret-hno/);
    const persisted = JSON.parse(rawStore);
    assert.equal(persisted.records.length, 0);
    assert.equal(persisted.syncMetadata.visitedUrls[fixture.detailUrl], undefined);
    assert.deepEqual(persisted.syncMetadata.canonicalCoverage, {});
    assert.equal(persisted.syncMetadata.lastDeepSyncAt, '');
    const runs = Object.values(persisted.syncMetadata.syncRuns);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].freshnessSafe, false);
    assert.equal(runs[0].categoryCompletion.visits, 'required_error');
    assert.equal(runs[0].errorCount, 1);
    assert.equal(runs[0].errors[0].reason, 'Execution context was destroyed at [url]');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
