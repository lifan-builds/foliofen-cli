// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { getRecentClinicalDateRange } from './clinical-dates.js';
import { buildSyntheticClinicalDemoStore } from './demo.js';
import { hashText, normalizePatient } from './identity.js';
import {
  buildDateRangeMarkdownExportDownload,
  buildMarkdownExportDownload,
  filterCardsByRecordDateRange,
} from './markdown-export.js';
import {
  DEFAULT_MAX_SYNC_AGE_MINUTES,
  DEFAULT_STORE_PATH,
} from './paths.js';
import { createRecordBrowserState } from './record-browser.js';
import { JsonMedicalStore } from '../storage/json-store.js';

export function assertFreshDeepSync({
  syncMetadata = {},
  maxAgeMinutes = DEFAULT_MAX_SYNC_AGE_MINUTES,
  now = new Date(),
} = {}) {
  const maxAgeNumber = Number(maxAgeMinutes);
  if (!Number.isFinite(maxAgeNumber) || maxAgeNumber < 1) {
    throw new Error('max sync age must be a positive number of minutes.');
  }
  const lastDeepSyncAt = syncMetadata?.lastDeepSyncAt || '';
  if (!lastDeepSyncAt) {
    throw new Error('No previous foliofen-cli deep sync timestamp is available. Run with --sync or --allow-stale-export.');
  }
  const lastDeepSyncTime = Date.parse(lastDeepSyncAt);
  if (Number.isNaN(lastDeepSyncTime)) {
    throw new Error(`foliofen-cli deep sync timestamp is invalid: ${lastDeepSyncAt}`);
  }
  const ageMinutes = (now.getTime() - lastDeepSyncTime) / 60000;
  if (ageMinutes > maxAgeNumber) {
    throw new Error(
      `foliofen-cli deep sync is stale (${Math.floor(ageMinutes)} minutes old; max ${maxAgeNumber}). Run with --sync or --allow-stale-export.`,
    );
  }
  return {
    lastDeepSyncAt,
    ageMinutes,
    maxAgeMinutes: maxAgeNumber,
  };
}

export async function readStoredRecords({
  storePath = DEFAULT_STORE_PATH,
  readOnly = false,
} = {}) {
  const store = new JsonMedicalStore({ storePath });
  if (readOnly) {
    return store.readRecordsReadOnly();
  }
  const [cards, records, syncMetadata] = await Promise.all([
    store.getIndexCards(),
    store.getAllRecords(),
    store.getSyncMetadata(),
  ]);
  return { cards, records, syncMetadata };
}

export async function readLocalClinicalRecords({
  storePath = DEFAULT_STORE_PATH,
  demo = false,
} = {}) {
  if (demo) {
    return buildSyntheticClinicalDemoStore();
  }
  let raw = '';
  try {
    raw = await readFile(storePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        cards: [],
        records: [],
        syncMetadata: { lastDeepSyncAt: '', lastIncrementalExportAt: '' },
        sourceFormat: 'json-store',
      };
    }
    throw error;
  }

  const ext = path.extname(String(storePath || '')).toLowerCase();
  const trimmed = raw.trim();
  const storeNormalizer = new JsonMedicalStore({ storePath });

  if (ext === '.jsonl' || looksLikeJsonlContent(trimmed)) {
    const parsed = parseAgentJsonlRecords(raw);
    const normalized = storeNormalizer.extractNormalizedRecordsReadOnly({
      records: parsed.records,
      indexCards: parsed.cards,
      syncMetadata: parsed.syncMetadata,
    });
    return { ...normalized, sourceFormat: 'jsonl-export' };
  }

  if (ext === '.md' || ext === '.markdown' || trimmed.startsWith('# ')) {
    const parsed = parseMarkdownExportRecords(raw);
    const normalized = storeNormalizer.extractNormalizedRecordsReadOnly({
      records: parsed.records,
      indexCards: parsed.cards,
      syncMetadata: parsed.syncMetadata,
    });
    return { ...normalized, sourceFormat: 'markdown-export' };
  }

  const parsedStore = trimmed ? JSON.parse(raw) : {};
  const normalized = storeNormalizer.extractNormalizedRecordsReadOnly(parsedStore);
  return { ...normalized, sourceFormat: 'json-store' };
}

function looksLikeJsonlContent(trimmed = '') {
  if (!trimmed.startsWith('{')) return false;
  const firstNewline = trimmed.indexOf('\n');
  if (firstNewline < 0) {
    try {
      const single = JSON.parse(trimmed);
      return ['manifest', 'record', 'chunk'].includes(single?.type);
    } catch {
      return false;
    }
  }
  const firstLine = trimmed.slice(0, firstNewline).trim();
  try {
    const parsedFirst = JSON.parse(firstLine);
    return Boolean(parsedFirst && typeof parsedFirst === 'object');
  } catch {
    return false;
  }
}

export function parseAgentJsonlRecords(content = '') {
  const lines = String(content || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`Invalid JSONL at line ${index + 1}: ${error.message}`);
      }
    });

  const manifest = lines.find((line) => line.type === 'manifest') || {};
  const recordLines = lines.filter((line) => line.type === 'record');
  const chunksByRecordId = new Map();
  for (const chunk of lines.filter((line) => line.type === 'chunk')) {
    const id = chunk.recordId || '';
    if (!id) continue;
    if (!chunksByRecordId.has(id)) chunksByRecordId.set(id, []);
    chunksByRecordId.get(id).push(chunk);
  }

  const seenIds = new Set();
  const records = [];
  const cards = [];

  for (const entry of recordLines) {
    const id = entry.recordId || entry.id || '';
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const orderedChunks = (chunksByRecordId.get(id) || [])
      .slice()
      .sort((a, b) => (a.chunkIndex ?? 0) - (b.chunkIndex ?? 0) || (a.charStart ?? 0) - (b.charStart ?? 0));
    const text = stitchChunks(orderedChunks);
    const category = entry.category || 'record';
    const recordType = entry.recordType || category;
    const isVisit = category === 'visits';
    const record = {
      id,
      patient: entry.patient || { key: '', label: '' },
      category,
      recordType,
      title: entry.title || 'Record',
      date: entry.date || entry.dateIso || '',
      rawText: text,
      ...(isVisit ? { clinicalText: text } : {}),
      summary: text.slice(0, 500),
      sourceUrl: entry.sourceUrl || '',
      extractedAt: entry.extractedAt || manifest.generatedAt || '',
      metadata: entry.metadata || {},
      documentAttachments: entry.attachments || [],
    };
    records.push(record);
    cards.push({
      id,
      patient: record.patient,
      category,
      recordType,
      title: record.title,
      date: record.date,
      snippet: text.slice(0, 500),
      sourceUrl: record.sourceUrl,
      extractedAt: record.extractedAt,
    });
  }

  return {
    records,
    cards,
    syncMetadata: {
      lastDeepSyncAt: manifest.syncMetadata?.lastDeepSyncAt || '',
      lastIncrementalExportAt: manifest.syncMetadata?.lastIncrementalExportAt || '',
    },
  };
}

function stitchChunks(chunks = []) {
  if (!chunks.length) return '';
  let assembled = '';
  for (const chunk of chunks) {
    const part = String(chunk.text || '');
    const start = Number(chunk.charStart);
    if (Number.isInteger(start) && start >= 0 && start <= assembled.length) {
      const skip = assembled.length - start;
      assembled += part.slice(skip);
    } else {
      assembled += (assembled && !assembled.endsWith('\n') ? '\n' : '') + part;
    }
  }
  return assembled;
}

export function parseMarkdownExportRecords(content = '') {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n');
  let generatedAt = '';
  const sections = [];
  let current = null;
  let activeSubheading = '';

  const commit = () => {
    if (!current || current.isGroupHeader) {
      current = null;
      activeSubheading = '';
      return;
    }
    sections.push(current);
    current = null;
    activeSubheading = '';
  };

  for (const line of lines) {
    if (!generatedAt) {
      const genMatch = line.match(/^Generated:\s*(.+)$/i);
      if (genMatch) {
        generatedAt = genMatch[1].trim();
        continue;
      }
    }
    const topMatch = line.match(/^##\s+\d+\.\s+(.+)$/);
    if (topMatch) {
      commit();
      current = {
        title: topMatch[1].trim(),
        patientLabel: '',
        date: '',
        category: '',
        recordType: '',
        sourceUrl: '',
        isGroupHeader: false,
        summaryLines: [],
        detailLines: [],
      };
      continue;
    }
    const groupedResultMatch = line.match(/^###\s+Result\s+\d+:\s+(.+)$/);
    if (groupedResultMatch) {
      commit();
      current = {
        title: groupedResultMatch[1].trim(),
        patientLabel: '',
        date: '',
        category: 'test-results',
        recordType: 'test-result',
        sourceUrl: '',
        isGroupHeader: false,
        summaryLines: [],
        detailLines: [],
      };
      continue;
    }
    if (!current) continue;

    const subMatch = line.match(/^#{3,4}\s+(Summary|Result Data|Details)\s*$/i);
    if (subMatch) {
      activeSubheading = subMatch[1].toLowerCase();
      continue;
    }

    if (!activeSubheading) {
      if (/^-\s+Records grouped:\s*\d+/i.test(line)) {
        current.isGroupHeader = true;
        continue;
      }
      const metaMatch = line.match(/^-\s+(Patient|Date|Category|Record type|Source):\s*(.+)$/i);
      if (metaMatch) {
        const key = metaMatch[1].toLowerCase();
        const val = metaMatch[2].trim();
        if (key === 'patient' && val !== 'Unknown') current.patientLabel = val;
        else if (key === 'date' && val !== 'Undated') current.date = val;
        else if (key === 'category') current.category = slugifyLabel(val);
        else if (key === 'record type') current.recordType = slugifyLabel(val);
        else if (key === 'source' && val !== 'Unavailable') current.sourceUrl = val;
      }
      continue;
    }

    if (activeSubheading === 'summary') {
      current.summaryLines.push(line);
    } else if (activeSubheading === 'details') {
      current.detailLines.push(line);
    }
  }
  commit();

  const records = sections.map((section, index) => {
    const patient = section.patientLabel ? normalizePatient(section.patientLabel) : { key: 'unknown-patient', label: '' };
    const category = section.category || 'record';
    const recordType = section.recordType || category;
    const rawDetails = section.detailLines.join('\n').trim();
    const details = rawDetails === 'No record text available.' ? '' : rawDetails;
    const summary = section.summaryLines.join('\n').trim() || details.slice(0, 500);
    const id = `md:${index + 1}:${hashText(`${patient.key}|${category}|${section.date}|${section.title}|${details}`)}`;
    return {
      id,
      patient,
      category,
      recordType,
      title: section.title || 'Record',
      date: section.date || '',
      rawText: details,
      ...(category === 'visits' ? { clinicalText: details } : {}),
      summary,
      sourceUrl: section.sourceUrl || '',
      extractedAt: generatedAt,
    };
  });

  const cards = records.map((record) => ({
    id: record.id,
    patient: record.patient,
    category: record.category,
    recordType: record.recordType,
    title: record.title,
    date: record.date,
    snippet: String(record.summary || record.rawText || '').slice(0, 500),
    sourceUrl: record.sourceUrl,
    extractedAt: record.extractedAt,
  }));

  return {
    records,
    cards,
    syncMetadata: { lastDeepSyncAt: generatedAt, lastIncrementalExportAt: '' },
  };
}

function slugifyLabel(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function normalizeSourceHost(value = '') {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).host;
  } catch {
    return raw.replace(/^\/\//, '').split('/')[0];
  }
}

function getSourceHost(card = {}, record = {}) {
  return normalizeSourceHost(card.sourceUrl || record.sourceUrl || '');
}

export function filterRecordCards({
  cards = [],
  records = [],
  patient = '',
  patientLabelExact = '',
  patientKey = '',
  sourceHost = '',
  category = '',
  categories = [],
  query = '',
} = {}) {
  const recordsById = records instanceof Map
    ? records
    : new Map(records.map((record) => [record.id, record]));
  let filteredCards = cards.filter((card) => recordsById.has(card.id));
  const expectedSourceHost = normalizeSourceHost(sourceHost);

  if (expectedSourceHost) {
    filteredCards = filteredCards.filter((card) => (
      getSourceHost(card, recordsById.get(card.id)) === expectedSourceHost
    ));
  }

  if (patient) {
    const needle = String(patient).toLowerCase();
    filteredCards = filteredCards.filter((card) => (
      String(card.patient?.label || '').toLowerCase().includes(needle)
    ));
  }

  if (patientLabelExact) {
    const expectedLabel = String(patientLabelExact).replace(/\s+/g, ' ').trim().toLowerCase();
    filteredCards = filteredCards.filter((card) => (
      String(card.patient?.label || card.patient?.name || '').replace(/\s+/g, ' ').trim().toLowerCase() === expectedLabel
    ));
  }

  if (categories.length) {
    const categorySet = new Set(categories);
    filteredCards = filteredCards.filter((card) => categorySet.has(card.category));
  }

  const state = createRecordBrowserState({
    cards: filteredCards,
    records: recordsById,
    patientKey,
    category,
    query,
    selectedRecordId: '',
    limit: Number.POSITIVE_INFINITY,
  });

  return {
    cards: state.filteredCards,
    recordsById,
    totalMatchingCount: state.totalMatchingCount,
    totalCardCount: state.cards.length,
  };
}

export async function loadScopedClinicalRecords(options = {}) {
  const {
    storePath = DEFAULT_STORE_PATH,
    demo = false,
    days,
    startDate: rawStartDate = '',
    endDate: rawEndDate = '',
    patient = '',
    patientLabelExact = '',
    patientKey = '',
    sourceHost = '',
    category = '',
    categories = [],
    query = '',
    now,
    generatedAt,
    cards: inputCards,
    records: inputRecords,
    syncMetadata: inputSyncMetadata,
    sourceFormat: inputSourceFormat,
  } = options;

  if (days !== undefined && days !== null && (!Number.isFinite(Number(days)) || Number(days) < 1)) {
    throw new Error('--days must be a positive number.');
  }

  const loaded = inputCards && inputRecords
    ? {
        cards: inputCards,
        records: inputRecords,
        syncMetadata: inputSyncMetadata || {},
        sourceFormat: inputSourceFormat || (demo ? 'synthetic-demo' : 'memory'),
        generatedAt,
      }
    : await readLocalClinicalRecords({ storePath, demo });

  const effectiveGeneratedAt = generatedAt
    || loaded.generatedAt
    || (demo ? '2026-01-15T12:00:00.000Z' : new Date().toISOString());
  const referenceNow = now || (demo ? new Date(effectiveGeneratedAt) : new Date());

  const filtered = filterRecordCards({
    cards: loaded.cards,
    records: loaded.records,
    patient,
    patientLabelExact,
    patientKey,
    sourceHost,
    category,
    categories,
    query,
  });

  let startDate = String(rawStartDate || '').trim();
  let endDate = String(rawEndDate || '').trim();
  if (days !== undefined && days !== null) {
    const range = getRecentClinicalDateRange({
      days: Number(days),
      startDate,
      endDate,
      now: referenceNow,
      utc: Boolean(demo),
    });
    startDate = range.startDate;
    endDate = range.endDate;
  }

  const cards = (startDate || endDate)
    ? filterCardsByRecordDateRange(filtered.cards, filtered.recordsById, { startDate, endDate })
    : filtered.cards;

  return {
    loaded,
    cards,
    records: loaded.records,
    recordsById: filtered.recordsById,
    syncMetadata: loaded.syncMetadata || {},
    sourceFormat: loaded.sourceFormat || 'json-store',
    generatedAt: effectiveGeneratedAt,
    referenceNow,
    startDate,
    endDate,
    totalMatchingCount: cards.length,
    totalCardCount: filtered.totalCardCount,
  };
}

export function buildRecordsMarkdownExport({
  cards = [],
  records = [],
  all = false,
  startDate = '',
  endDate = '',
  filters = {},
  generatedAt,
} = {}) {
  const recordsById = records instanceof Map
    ? records
    : new Map(records.map((record) => [record.id, record]));
  const exportDownload = all
    ? buildMarkdownExportDownload({
        generatedAt,
        cards,
        records: recordsById,
        filters,
      })
    : buildDateRangeMarkdownExportDownload({
        generatedAt,
        startDate,
        endDate,
        cards,
        records: recordsById,
        filters,
      });
  const exportedCards = all
    ? cards
    : filterCardsByRecordDateRange(cards, recordsById, { startDate, endDate });
  return {
    ...exportDownload,
    exportedCards,
  };
}
