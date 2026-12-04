// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import {
  getRecentClinicalDateRange,
  normalizeClinicalDateForRange,
} from './clinical-dates.js';
import { filterCardsByRecordDateRange } from './markdown-export.js';
import { DEFAULT_STORE_PATH } from './paths.js';
import { getRecordDisplayText } from './record-browser.js';
import {
  filterRecordCards,
  normalizeSourceHost,
  readLocalClinicalRecords,
} from './record-exports.js';

export const CLINICAL_BRIEF_ATTRIBUTION = 'Based on Foliofen CLI by lifan-builds (https://github.com/lifan-builds/foliofen-cli)';
export const CLINICAL_BRIEF_DISCLAIMER = 'For informational and visit-preparation use only. This is not medical advice.';

const OUT_OF_RANGE_FLAGS = new Set(['high', 'low', 'abnormal', 'critical', 'positive', 'detected']);

export async function buildClinicalBrief(options = {}) {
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
    now,
    generatedAt,
  } = options;

  if (days !== undefined && days !== null && (!Number.isFinite(Number(days)) || Number(days) < 1)) {
    throw new Error('--days must be a positive number.');
  }

  const loaded = options.cards && options.records
    ? {
        cards: options.cards,
        records: options.records,
        syncMetadata: options.syncMetadata || {},
        sourceFormat: options.sourceFormat || (demo ? 'synthetic-demo' : 'memory'),
        generatedAt: options.generatedAt,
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
  });

  let startDate = String(rawStartDate || '').trim();
  let endDate = String(rawEndDate || '').trim();
  if (days !== undefined && days !== null) {
    const range = getRecentClinicalDateRange({
      days: Number(days),
      startDate,
      endDate,
      now: referenceNow,
    });
    startDate = range.startDate;
    endDate = range.endDate;
  }

  const matchingCards = (startDate || endDate)
    ? filterCardsByRecordDateRange(filtered.cards, filtered.recordsById, { startDate, endDate })
    : filtered.cards;
  const recordsById = filtered.recordsById;

  const clinicalDates = matchingCards
    .map((card) => normalizeClinicalDateForRange(card.date || recordsById.get(card.id)?.date || ''))
    .filter(Boolean)
    .sort();

  const patients = collectDistinctPatients(matchingCards, recordsById);
  const labTrends = extractLabTrends({ cards: matchingCards, recordsById });
  const medications = extractMedicationsSummary({ cards: matchingCards, recordsById });
  const conditions = extractConditionsSummary({ cards: matchingCards, recordsById });
  const visits = extractVisitsDigest({ cards: matchingCards, recordsById, limit: 10 });
  const visitPrepQuestions = buildVisitPrepQuestions({
    labTrends,
    medications,
    conditions,
    visits,
  });

  return {
    schemaVersion: 1,
    generatedAt: effectiveGeneratedAt,
    demo: Boolean(demo),
    disclaimer: CLINICAL_BRIEF_DISCLAIMER,
    attribution: CLINICAL_BRIEF_ATTRIBUTION,
    scope: {
      sourceFormat: loaded.sourceFormat || 'json-store',
      patientFilter: patientLabelExact || patient || patientKey || '',
      sourceHost: normalizeSourceHost(sourceHost),
      days: days !== undefined && days !== null ? Math.floor(Number(days)) : null,
      startDate,
      endDate,
      totalMatchingRecords: matchingCards.length,
      clinicalDateRange: {
        startDate: clinicalDates[0] || '',
        endDate: clinicalDates.at(-1) || '',
      },
      patients,
    },
    labTrends,
    medications,
    conditions,
    visits,
    visitPrepQuestions,
  };
}

export function extractLabTrends({
  cards = [],
  recordsById = new Map(),
  analyte = '',
  onlyOutOfRange = false,
} = {}) {
  const byAnalyte = new Map();
  const analyteNeedle = String(analyte || '').trim().toLowerCase();

  for (const card of cards) {
    const record = recordsById.get(card.id) || {};
    if ((card.category || record.category) !== 'test-results') continue;
    const rawDate = record.date || card.date || '';
    const dateIso = normalizeClinicalDateForRange(rawDate);
    const observations = extractRecordLabObservations(card, record, { rawDate, dateIso });
    for (const obs of observations) {
      if (analyteNeedle && !obs.analyte.toLowerCase().includes(analyteNeedle)) continue;
      if (!byAnalyte.has(obs.analyteKey)) {
        byAnalyte.set(obs.analyteKey, {
          analyte: obs.analyte,
          analyteKey: obs.analyteKey,
          observations: [],
        });
      }
      byAnalyte.get(obs.analyteKey).observations.push(obs);
    }
  }

  const series = [];
  for (const entry of byAnalyte.values()) {
    const sorted = entry.observations
      .slice()
      .sort((a, b) => (a.dateIso || '').localeCompare(b.dateIso || '') || String(a.recordId).localeCompare(String(b.recordId)));
    const deduped = [];
    const seenDayVal = new Set();
    for (const obs of sorted) {
      const key = `${obs.dateIso || obs.date}|${obs.value}|${obs.flag}`;
      if (seenDayVal.has(key)) continue;
      seenDayVal.add(key);
      deduped.push(obs);
    }
    if (!deduped.length) continue;

    const first = deduped[0];
    const previous = deduped.length >= 2 ? deduped[deduped.length - 2] : null;
    const latest = deduped[deduped.length - 1];
    const hasNumericPair = previous && latest.numericValue !== null && previous.numericValue !== null;
    const deltaFromPrevious = hasNumericPair
      ? roundLabNumber(latest.numericValue - previous.numericValue)
      : null;
    const deltaFromFirst = deduped.length >= 2 && latest.numericValue !== null && first.numericValue !== null
      ? roundLabNumber(latest.numericValue - first.numericValue)
      : null;

    let direction = 'single';
    let arrow = '—';
    if (hasNumericPair) {
      if (Math.abs(deltaFromPrevious) < 1e-9) {
        direction = 'stable';
        arrow = '→';
      } else if (deltaFromPrevious > 0) {
        direction = 'rising';
        arrow = '↑';
      } else {
        direction = 'falling';
        arrow = '↓';
      }
    } else if (deduped.length >= 2) {
      direction = latest.value === previous.value ? 'stable' : 'changed';
      arrow = latest.value === previous.value ? '→' : '↔';
    }

    const outOfRange = Boolean(latest.outOfRange);
    if (onlyOutOfRange && !outOfRange) continue;

    series.push({
      analyte: latest.analyte || entry.analyte,
      analyteKey: entry.analyteKey,
      units: latest.units || previous?.units || first.units || '',
      referenceRange: latest.referenceRange || previous?.referenceRange || first.referenceRange || '',
      observationCount: deduped.length,
      first: stripInternalObs(first),
      previous: previous ? stripInternalObs(previous) : null,
      latest: stripInternalObs(latest),
      deltaFromPrevious,
      deltaFromFirst,
      formattedDelta: formatSignedDelta(deltaFromPrevious, latest.units || previous?.units || ''),
      direction,
      arrow,
      outOfRange,
      newlyOutOfRange: Boolean(outOfRange && previous && !previous.outOfRange),
      normalizedFromPrior: Boolean(!outOfRange && previous?.outOfRange),
      anyOutOfRange: deduped.some((item) => item.outOfRange),
      observations: deduped.map(stripInternalObs),
    });
  }

  return series.sort((a, b) => (
    Number(b.outOfRange) - Number(a.outOfRange)
    || Number(b.observationCount > 1) - Number(a.observationCount > 1)
    || (b.latest.dateIso || '').localeCompare(a.latest.dateIso || '')
    || a.analyte.localeCompare(b.analyte)
  ));
}

function stripInternalObs(obs) {
  const { analyteKey: _key, analyte: _name, ...rest } = obs;
  return rest;
}

function extractRecordLabObservations(card = {}, record = {}, { rawDate = '', dateIso = '' } = {}) {
  const text = getRecordDisplayText(record, card);
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const fallbackName = cleanAnalyteName(record.metadata?.analyte || card.metadata?.analyte || card.title || record.title || '');
  const components = parseLabComponentsFromLines(lines, fallbackName);

  if (!components.length && record.metadata?.labValues && typeof record.metadata.labValues === 'object') {
    for (const [key, num] of Object.entries(record.metadata.labValues)) {
      if (!Number.isFinite(num)) continue;
      const name = Object.keys(record.metadata.labValues).length === 1 && fallbackName ? fallbackName : key;
      components.push({
        name,
        value: String(num),
        numericValue: num,
        comparator: '',
        units: '',
        referenceRange: '',
        flag: '',
      });
    }
  }

  return components.map((comp) => {
    const units = comp.units || extractUnitsFromReferenceRange(comp.referenceRange);
    const evaluated = evaluateLabRange({
      numericValue: comp.numericValue,
      comparator: comp.comparator,
      referenceRange: comp.referenceRange,
      explicitFlag: comp.flag,
    });
    const cleanName = cleanAnalyteName(comp.name);
    return {
      analyte: cleanName,
      analyteKey: canonicalAnalyteKey(cleanName),
      date: rawDate || dateIso,
      dateIso,
      value: comp.comparator ? `${comp.comparator}${comp.value}` : comp.value,
      numericValue: comp.numericValue,
      units,
      referenceRange: comp.referenceRange || '',
      flag: evaluated.flag,
      outOfRange: evaluated.outOfRange,
      recordId: card.id || record.id || '',
    };
  }).filter((obs) => obs.analyte && obs.value);
}

function parseLabComponentsFromLines(lines = [], fallbackName = '') {
  const components = [];
  let current = null;

  const commit = () => {
    if (current?.name && current.value !== undefined && current.value !== '') {
      components.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    if (isLabMetadataLine(line)) continue;

    const reference = line.match(/^(?:normal range|normal value|reference range|ref range)\s*:?\s*(.+)$/i);
    if (reference) {
      if (current) current.referenceRange = reference[1].trim();
      continue;
    }

    const labeledValue = line.match(/^(?:your value(?: is)?|value(?: is)?|sample value)\s*:?\s*(.+)$/i);
    if (labeledValue) {
      if (!current && fallbackName && !isPanelTitle(fallbackName)) {
        current = { name: fallbackName };
      }
      if (current) Object.assign(current, parseLabValueTokens(labeledValue[1]));
      continue;
    }

    const inlineLabeled = line.match(/^(.+?)\s+(?:your\s+)?value(?:\s+is)?\s*:?\s*(.+)$/i);
    if (inlineLabeled && isCandidateComponentName(inlineLabeled[1])) {
      commit();
      current = {
        name: inlineLabeled[1].trim(),
        ...parseLabValueTokens(inlineLabeled[2]),
      };
      continue;
    }

    const tabular = parseTabularLabLine(line);
    if (tabular) {
      commit();
      components.push(tabular);
      continue;
    }

    const standaloneFlag = line.match(/^(High|Low|Abnormal|Critical)$/i);
    if (standaloneFlag && current && current.value && !current.flag) {
      current.flag = titleCaseFlag(standaloneFlag[1]);
      continue;
    }

    if (isCandidateComponentName(line)) {
      commit();
      current = { name: line };
    }
  }
  commit();
  return components;
}

function parseTabularLabLine(line = '') {
  const match = line.match(
    /^([A-Za-z][A-Za-z0-9 (),/+-]{1,60}?)\s+([<>]?\s*[-+]?\d+(?:\.\d+)?)(?:\s+(High|Low|Abnormal|Critical))?(?:\s+([A-Za-z%/][A-Za-z0-9%/.-]{0,16}))?\s+(\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?(?:\s*[A-Za-z%/][A-Za-z0-9%/.-]{0,16})?|[<>]=?\s*\d+(?:\.\d+)?(?:\s*[A-Za-z%/][A-Za-z0-9%/.-]{0,16})?)$/i,
  );
  if (!match) return null;
  const name = match[1].trim();
  if (!isCandidateComponentName(name)) return null;
  const rawNum = match[2].replace(/\s+/g, '');
  const comparator = rawNum.startsWith('<') || rawNum.startsWith('>') ? rawNum[0] : '';
  const numStr = comparator ? rawNum.slice(1) : rawNum;
  const numericValue = Number(numStr);
  return {
    name,
    value: numStr,
    numericValue: Number.isFinite(numericValue) ? numericValue : null,
    comparator,
    units: (match[4] || '').trim(),
    referenceRange: (match[5] || '').trim(),
    flag: match[3] ? titleCaseFlag(match[3]) : '',
  };
}

function parseLabValueTokens(raw = '') {
  const cleaned = String(raw || '').replace(/\.$/, '').trim();
  const flagMatch = cleaned.match(/\b(Critical|High|Low|Abnormal|Normal|Positive|Negative|Detected|Not detected)\b/i);
  const flag = flagMatch ? titleCaseFlag(flagMatch[1]) : '';
  const withoutFlag = flagMatch
    ? `${cleaned.slice(0, flagMatch.index)} ${cleaned.slice(flagMatch.index + flagMatch[0].length)}`.replace(/\s+/g, ' ').trim()
    : cleaned;

  const numMatch = withoutFlag.match(/^([<>])?\s*([-+]?\d+(?:\.\d+)?)(?:\s*([A-Za-z%/][A-Za-z0-9%/.\- ]{0,24}))?$/);
  if (numMatch) {
    const numericValue = Number(numMatch[2]);
    return {
      comparator: numMatch[1] || '',
      value: numMatch[2],
      numericValue: Number.isFinite(numericValue) ? numericValue : null,
      units: (numMatch[3] || '').trim(),
      flag,
    };
  }

  return {
    comparator: '',
    value: withoutFlag || flag,
    numericValue: null,
    units: '',
    flag,
  };
}

function evaluateLabRange({ numericValue, comparator = '', referenceRange = '', explicitFlag = '' }) {
  const normalizedFlag = String(explicitFlag || '').trim();
  const lower = normalizedFlag.toLowerCase();
  if (OUT_OF_RANGE_FLAGS.has(lower)) {
    return { flag: normalizedFlag, outOfRange: true };
  }
  if (['normal', 'negative', 'not detected'].includes(lower)) {
    return { flag: lower === 'normal' ? '' : normalizedFlag, outOfRange: false };
  }

  if (numericValue === null || !Number.isFinite(numericValue) || comparator || !referenceRange) {
    return { flag: '', outOfRange: false };
  }

  const span = referenceRange.match(/^\s*(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)/);
  if (span) {
    const min = Number(span[1]);
    const max = Number(span[2]);
    if (Number.isFinite(min) && Number.isFinite(max)) {
      if (numericValue < min) return { flag: 'Low', outOfRange: true };
      if (numericValue > max) return { flag: 'High', outOfRange: true };
      return { flag: '', outOfRange: false };
    }
  }

  const upper = referenceRange.match(/^\s*(<=?)\s*(-?\d+(?:\.\d+)?)/);
  if (upper) {
    const max = Number(upper[2]);
    const violated = upper[1] === '<' ? numericValue >= max : numericValue > max;
    if (violated) return { flag: 'High', outOfRange: true };
    return { flag: '', outOfRange: false };
  }

  const lowerBound = referenceRange.match(/^\s*(>=?)\s*(-?\d+(?:\.\d+)?)/);
  if (lowerBound) {
    const min = Number(lowerBound[2]);
    const violated = lowerBound[1] === '>' ? numericValue <= min : numericValue < min;
    if (violated) return { flag: 'Low', outOfRange: true };
    return { flag: '', outOfRange: false };
  }

  return { flag: '', outOfRange: false };
}

function extractUnitsFromReferenceRange(referenceRange = '') {
  const spanUnits = String(referenceRange || '').match(/-?\d+(?:\.\d+)?\s*(?:-\s*-?\d+(?:\.\d+)?)?\s+([A-Za-z%/][A-Za-z0-9%/.-]{0,20})\s*$/);
  return spanUnits ? spanUnits[1].trim() : '';
}

function isLabMetadataLine(line = '') {
  return /^(?:final result|results?|test results?|result value ref range|component|source visit note|collected|collected on|collection date|collection time|resulted|resulted on|result date|synthetic example only)\b/i
    .test(line)
    || /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},\s+\d{4}\b/i.test(line);
}

function isCandidateComponentName(line = '') {
  const value = String(line || '').trim();
  if (!/[A-Za-z]/.test(value)) return false;
  if (value.length < 2 || value.length > 100) return false;
  if (/^(?:normal|abnormal|high|low|critical|positive|negative|detected|not detected)$/i.test(value)) return false;
  if (/\b(?:your value|normal range|normal value|reference range|collected on|resulted on|sourceUrl)\b/i.test(value)) return false;
  if (/[:.]$/.test(value)) return false;
  return true;
}

function isPanelTitle(name = '') {
  return /\b(?:panel|cbc|complete blood count|comprehensive metabolic|basic metabolic|lipid panel)\b/i.test(name);
}

function cleanAnalyteName(name = '') {
  return String(name || '')
    .replace(/\s+\((?:High|Low|Abnormal|Normal|Critical)\)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalAnalyteKey(name = '') {
  return cleanAnalyteName(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function titleCaseFlag(flag = '') {
  return String(flag || '').toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function roundLabNumber(value) {
  return Number(value.toFixed(4));
}

function formatSignedDelta(delta, units = '') {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return '—';
  const sign = delta > 0 ? '+' : '';
  const unitSuffix = units ? ` ${units}` : '';
  return `${sign}${delta}${unitSuffix}`;
}

export function extractMedicationsSummary({
  cards = [],
  recordsById = new Map(),
  activeOnly = false,
} = {}) {
  const medications = [];
  const seenKeys = new Set();

  for (const card of cards) {
    const record = recordsById.get(card.id) || {};
    if ((card.category || record.category) !== 'medications') continue;
    const text = getRecordDisplayText(record, card);
    const name = String(card.title || record.title || firstLine(text) || '').trim();
    if (!name) continue;
    const key = canonicalMedicationKey(name);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const status = /\b(?:discontinued|stopped taking|ended|inactive)\b/i.test(text)
      ? 'discontinued'
      : 'active';
    if (activeOnly && status !== 'active') continue;

    const instructions = matchLineField(text, /\b(Take\s+[^.\n]+(?:\.)?)/i)
      || matchLineField(text, /\bInstructions?\s*:\s*([^\n]+)/i);
    const commonName = matchLineField(text, /\bCommonly known as:\s*([^\n.]+)/i);
    const startedDate = matchLineField(text, /\bStarted taking\s+([A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})/i);
    const prescribedDate = matchLineField(text, /\bPrescribed\s+([A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})/i);
    const date = card.date || record.date || startedDate || prescribedDate || '';

    medications.push({
      name,
      commonName,
      instructions,
      status,
      startedDate,
      prescribedDate,
      date,
      dateIso: normalizeClinicalDateForRange(date),
      source: 'medications-record',
      recordId: card.id || record.id || '',
    });
  }

  if (!medications.length) {
    for (const card of cards) {
      const record = recordsById.get(card.id) || {};
      if (!['visits', 'health-summary'].includes(card.category || record.category)) continue;
      const text = getRecordDisplayText(record, card);
      const embedded = extractEmbeddedMedications(text);
      for (const item of embedded) {
        const key = canonicalMedicationKey(item);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const date = card.date || record.date || '';
        medications.push({
          name: item,
          commonName: '',
          instructions: '',
          status: 'active',
          startedDate: '',
          prescribedDate: '',
          date,
          dateIso: normalizeClinicalDateForRange(date),
          source: 'embedded-note',
          recordId: card.id || record.id || '',
        });
      }
    }
  }

  return medications;
}

function extractEmbeddedMedications(text = '') {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim());
  const found = [];
  let inMedSection = false;
  for (const line of lines) {
    if (/^(?:Active Medications?|Current Medications?)\s*:?\s*$/i.test(line)) {
      inMedSection = true;
      continue;
    }
    const inline = line.match(/^(?:Active Medications?|Current Medications?)\s*:\s*(.+)$/i);
    if (inline) {
      found.push(...inline[1].split(/;\s*/).map((part) => part.trim()).filter(Boolean));
      inMedSection = false;
      continue;
    }
    if (inMedSection) {
      if (!line || /^[A-Z][A-Za-z /]+:\s*$/.test(line)) {
        inMedSection = false;
        continue;
      }
      const bullet = line.replace(/^[-*•]\s*/, '').trim();
      if (bullet && /\b(?:mg|mcg|tablet|capsule|daily|twice|po|inhale|drops?|patch|solution)\b/i.test(bullet)) {
        found.push(bullet);
      }
    }
  }
  return found;
}

function canonicalMedicationKey(name = '') {
  return String(name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function extractConditionsSummary({
  cards = [],
  recordsById = new Map(),
} = {}) {
  const conditions = [];
  const seen = new Set();

  const addCondition = (rawName, { date = '', recordId = '', source = 'health-summary' } = {}) => {
    const cleaned = String(rawName || '')
      .replace(/^[-*•\d.)\s]+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 3 || cleaned.length > 140) return;
    if (/^(?:active health issues|problem list|health summary|active problems|diagnoses|none|no known)\b/i.test(cleaned)) return;
    const baseKey = cleaned.toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    if (!baseKey || seen.has(baseKey)) return;
    seen.add(baseKey);
    conditions.push({
      name: cleaned,
      status: /\b(?:resolved|history of|inactive)\b/i.test(cleaned) ? 'resolved' : 'active',
      date,
      dateIso: normalizeClinicalDateForRange(date),
      source,
      recordId,
    });
  };

  for (const card of cards) {
    const record = recordsById.get(card.id) || {};
    const category = card.category || record.category || '';
    const text = getRecordDisplayText(record, card);
    const date = card.date || record.date || '';
    const recordId = card.id || record.id || '';

    if (['health-summary', 'conditions', 'problems'].includes(category)) {
      const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        if (line === (card.title || record.title)) continue;
        addCondition(line, { date, recordId, source: 'health-summary' });
      }
    }
  }

  for (const card of cards) {
    const record = recordsById.get(card.id) || {};
    if ((card.category || record.category) !== 'visits') continue;
    const text = getRecordDisplayText(record, card);
    const date = card.date || record.date || '';
    const recordId = card.id || record.id || '';
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
    let inAssessment = false;
    for (const line of lines) {
      if (/^(?:Assessment(?: and Plan)?|Problem List|Diagnoses|Impression)\s*:?\s*$/i.test(line)) {
        inAssessment = true;
        continue;
      }
      if (inAssessment) {
        if (/^(?:Follow-up|Instructions|Medications|Plan|Subjective|Objective)\s*:/i.test(line)) {
          inAssessment = false;
          continue;
        }
        const numberedProblem = line.match(/^(?:\d+[.)]|[-*•])\s*([A-Z][A-Za-z0-9 /'-]{2,60})\s*:/);
        if (numberedProblem) {
          addCondition(numberedProblem[1], { date, recordId, source: 'visit-assessment' });
        }
      }
    }
  }

  return conditions;
}

export function extractVisitsDigest({
  cards = [],
  recordsById = new Map(),
  limit = 10,
  includeFullText = false,
} = {}) {
  const visitCards = cards.filter((card) => {
    const record = recordsById.get(card.id) || {};
    return (card.category || record.category) === 'visits';
  });

  const maxItems = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 10;

  return visitCards.slice(0, maxItems).map((card) => {
    const record = recordsById.get(card.id) || {};
    const text = getRecordDisplayText(record, card).trim();
    const title = card.title || record.title || 'Visit';
    const date = card.date || record.date || '';
    const clinician = extractClinician(title, text);
    const highlights = extractVisitHighlights(text, title);
    const followUpItems = extractFollowUpItems(text);

    return {
      id: card.id || record.id || '',
      date,
      dateIso: normalizeClinicalDateForRange(date),
      title,
      recordType: card.recordType || record.recordType || 'visit',
      clinician,
      highlights,
      followUpItems,
      sourceUrl: card.sourceUrl || record.sourceUrl || '',
      ...(includeFullText ? { text } : {}),
    };
  });
}

function extractClinician(title = '', text = '') {
  const combined = `${title}\n${text.slice(0, 400)}`;
  const match = combined.match(/\b(?:signed by|by|with)\s+([A-Z][A-Za-z'.-]+(?:\s+[A-Z][A-Za-z'.-]+){0,3}(?:,\s*(?:MD|DO|NP|PA-C|PA|RN|CNM|APRN|PhD))?)/);
  if (!match) return '';
  return match[1].replace(/\s+at\s+\d.*$/i, '').trim();
}

function extractVisitHighlights(text = '', title = '') {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .filter((line) => line !== title && !/^Synthetic example only\.?$/i.test(line));

  const cleaned = lines
    .map((line) => line.replace(/^Synthetic example only\.\s*/i, '').trim())
    .filter(Boolean);

  const assessmentIdx = cleaned.findIndex((line) => /^(?:Assessment(?: and Plan)?|Impression|Plan|Instructions|Follow-up)\b/i.test(line));
  const candidateSlice = assessmentIdx >= 0
    ? cleaned.slice(assessmentIdx, assessmentIdx + 6)
    : cleaned.slice(0, 4);

  return candidateSlice
    .filter((line) => !/^(?:Assessment(?: and Plan)?|Impression|Plan|Instructions)\s*:?\s*$/i.test(line))
    .slice(0, 4);
}

function extractFollowUpItems(text = '') {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const items = [];
  for (const line of lines) {
    if (/\b(?:follow[- ]?up|return in|recheck|repeat\s+[a-z0-9 ]+(?:in|panel|lab|test))\b/i.test(line)) {
      const cleaned = line
        .replace(/^Synthetic example only\.\s*/i, '')
        .replace(/^(?:Follow-up|Instructions)\s*:\s*/i, '')
        .trim();
      if (cleaned && !items.includes(cleaned)) items.push(cleaned);
    }
  }
  return items.slice(0, 3);
}

export function buildVisitPrepQuestions({
  labTrends = [],
  medications = [],
  conditions = [],
  visits = [],
} = {}) {
  const questions = [];
  let seq = 1;
  const nextId = () => `prep-q-${seq++}`;

  for (const trend of labTrends) {
    if (!trend.outOfRange) continue;
    const latestUnit = trend.units ? ` ${trend.units}` : '';
    const latestValueLabel = `${trend.latest.value}${latestUnit}`;
    const flagLabel = trend.latest.flag || 'Out of range';
    const rangeClause = trend.referenceRange ? `; reference ${trend.referenceRange}` : '';
    const dateClause = trend.latest.dateIso || trend.latest.date || 'latest result';

    if (trend.previous) {
      const prevValueLabel = `${trend.previous.value}${latestUnit}`;
      const prevDate = trend.previous.dateIso || trend.previous.date || 'prior test';
      const deltaNote = trend.deltaFromPrevious !== null ? ` (${trend.formattedDelta})` : '';
      questions.push({
        id: nextId(),
        category: 'lab-trend',
        priority: 'high',
        question: `${trend.analyte} is ${latestValueLabel} (${flagLabel}${rangeClause}) on ${dateClause}, compared with ${prevValueLabel} on ${prevDate}${deltaNote}. What is driving this ${trend.direction} trend, and should we adjust treatment or recheck timing?`,
        basis: {
          analyte: trend.analyte,
          latestDate: dateClause,
          latestValue: latestValueLabel,
          flag: flagLabel,
          direction: trend.direction,
          recordIds: [trend.previous.recordId, trend.latest.recordId].filter(Boolean),
        },
      });
    } else {
      questions.push({
        id: nextId(),
        category: 'lab-trend',
        priority: 'high',
        question: `${trend.analyte} was ${latestValueLabel} (${flagLabel}${rangeClause}) on ${dateClause}. Does this result warrant repeat testing or any change in care?`,
        basis: {
          analyte: trend.analyte,
          latestDate: dateClause,
          latestValue: latestValueLabel,
          flag: flagLabel,
          direction: trend.direction,
          recordIds: [trend.latest.recordId].filter(Boolean),
        },
      });
    }
  }

  for (const trend of labTrends) {
    if (!trend.normalizedFromPrior || !trend.previous) continue;
    const latestUnit = trend.units ? ` ${trend.units}` : '';
    const dateClause = trend.latest.dateIso || trend.latest.date || 'latest result';
    const prevDate = trend.previous.dateIso || trend.previous.date || 'prior test';
    questions.push({
      id: nextId(),
      category: 'lab-trend',
      priority: 'medium',
      question: `${trend.analyte} moved back within reference range at ${trend.latest.value}${latestUnit} on ${dateClause} (from ${trend.previous.value}${latestUnit} on ${prevDate}). Should we continue the current plan unchanged?`,
      basis: {
        analyte: trend.analyte,
        latestDate: dateClause,
        latestValue: `${trend.latest.value}${latestUnit}`,
        flag: 'Normal',
        direction: trend.direction,
        recordIds: [trend.previous.recordId, trend.latest.recordId].filter(Boolean),
      },
    });
  }

  const activeMeds = medications.filter((med) => med.status === 'active');
  if (activeMeds.length) {
    const medNames = activeMeds.slice(0, 4).map((med) => med.name).join(', ');
    questions.push({
      id: nextId(),
      category: 'medication',
      priority: 'medium',
      question: `Are any dose, timing, side-effect, or refill adjustments needed for active medications (${medNames})?`,
      basis: {
        medications: activeMeds.map((med) => med.name),
        recordIds: activeMeds.map((med) => med.recordId).filter(Boolean),
      },
    });
  }

  const latestVisitWithFollowUp = visits.find((visit) => visit.followUpItems.length > 0);
  if (latestVisitWithFollowUp) {
    const followUpText = latestVisitWithFollowUp.followUpItems[0];
    const visitDate = latestVisitWithFollowUp.dateIso || latestVisitWithFollowUp.date || 'recent visit';
    questions.push({
      id: nextId(),
      category: 'visit-followup',
      priority: 'medium',
      question: `The ${visitDate} visit note ("${latestVisitWithFollowUp.title}") noted: "${followUpText}" — are all planned follow-ups and interval checks on schedule?`,
      basis: {
        visitDate,
        visitTitle: latestVisitWithFollowUp.title,
        recordIds: [latestVisitWithFollowUp.id].filter(Boolean),
      },
    });
  }

  if (!questions.length) {
    const conditionList = conditions.slice(0, 3).map((item) => item.name).join(', ');
    questions.push({
      id: nextId(),
      category: 'general',
      priority: 'routine',
      question: conditionList
        ? `Based on current health issues (${conditionList}), what preventive screenings or follow-up labs should we schedule next?`
        : 'Are there any recommended preventive screenings, routine lab updates, or care-plan updates to review at this visit?',
      basis: {
        recordIds: conditions.map((item) => item.recordId).filter(Boolean),
      },
    });
  }

  return questions;
}

export function formatLabTrendsMarkdownTable(labTrends = []) {
  if (!labTrends.length) {
    return 'No structured lab trend components matched the selected window.';
  }
  const header = [
    '| Analyte | Latest | Reference Range | Flag | Prior | Delta | Trend | Points |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  const rows = labTrends.map((trend) => {
    const unitSuffix = trend.units ? ` ${trend.units}` : '';
    const latestDate = trend.latest.dateIso || trend.latest.date || '';
    const latestCell = `${escapeTableCell(`${trend.latest.value}${unitSuffix}`)}${latestDate ? ` (${escapeTableCell(latestDate)})` : ''}`;
    const refCell = escapeTableCell(trend.referenceRange || '—');
    const flagCell = trend.outOfRange
      ? `**${escapeTableCell(trend.latest.flag || 'Abnormal')}**`
      : escapeTableCell(trend.latest.flag || 'Normal');
    const prevDate = trend.previous ? (trend.previous.dateIso || trend.previous.date || '') : '';
    const priorCell = trend.previous
      ? `${escapeTableCell(`${trend.previous.value}${unitSuffix}`)}${prevDate ? ` (${escapeTableCell(prevDate)})` : ''}`
      : '—';
    const deltaCell = escapeTableCell(trend.formattedDelta || '—');
    const trendCell = `${trend.arrow} ${trend.direction}`;
    return `| ${escapeTableCell(trend.analyte)} | ${latestCell} | ${refCell} | ${flagCell} | ${priorCell} | ${deltaCell} | ${trendCell} | ${trend.observationCount} |`;
  });
  return [...header, ...rows].join('\n');
}

export function formatClinicalBriefMarkdown(brief) {
  const patientSummary = brief.scope.patients.length
    ? brief.scope.patients.map((p) => p.label || p.key).join(', ')
    : (brief.scope.patientFilter || 'None matched');
  const windowLabel = brief.scope.startDate || brief.scope.endDate
    ? `${brief.scope.startDate || 'beginning'} to ${brief.scope.endDate || 'latest'}${brief.scope.days ? ` (${brief.scope.days}d window)` : ''}`
    : (brief.scope.clinicalDateRange.startDate
        ? `${brief.scope.clinicalDateRange.startDate} to ${brief.scope.clinicalDateRange.endDate} (all stored dates)`
        : 'All stored dates');

  const lines = [
    '# Foliofen Clinical Brief',
    '',
    `- Generated: ${brief.generatedAt}`,
    `- Source: ${brief.demo ? 'Synthetic demo store (no patient data)' : brief.scope.sourceFormat}`,
    `- Patient(s): ${patientSummary}`,
    `- Date window: ${windowLabel}`,
    `- Records analyzed: ${brief.scope.totalMatchingRecords}`,
    `- Disclaimer: ${brief.disclaimer}`,
    '',
    '## Longitudinal Lab Trends',
    '',
    formatLabTrendsMarkdownTable(brief.labTrends),
    '',
    '## Active Medications & Conditions',
    '',
    '### Active Medications',
    '',
  ];

  const activeMeds = brief.medications.filter((med) => med.status === 'active');
  if (!activeMeds.length) {
    lines.push('No active medications found in the selected records.', '');
  } else {
    for (const med of activeMeds) {
      const parts = [
        med.commonName ? `commonly known as ${med.commonName}` : '',
        med.instructions ? med.instructions.replace(/\.\s*$/, '') : '',
        med.startedDate ? `started ${med.startedDate}` : (med.date ? `dated ${med.date}` : ''),
      ].filter(Boolean);
      lines.push(`- **${med.name}**${parts.length ? ` — ${parts.join('; ')}` : ''}`);
    }
    lines.push('');
  }

  lines.push('### Conditions & Health Summary', '');
  if (!brief.conditions.length) {
    lines.push('No structured conditions or problem-list entries found in the selected records.', '');
  } else {
    for (const cond of brief.conditions) {
      const hasEmbeddedYear = /\([^)]*\b\d{4}\b[^)]*\)/.test(cond.name);
      const suffix = cond.date && !hasEmbeddedYear ? ` (${cond.date})` : '';
      lines.push(`- ${cond.name}${suffix}`);
    }
    lines.push('');
  }

  lines.push('## Recent Visit Notes Digest', '');
  if (!brief.visits.length) {
    lines.push('No visit notes found in the selected records.', '');
  } else {
    for (const visit of brief.visits) {
      const datePrefix = visit.dateIso || visit.date || 'Undated';
      const clinicianSuffix = visit.clinician ? ` (${visit.clinician})` : '';
      lines.push(`### ${datePrefix} — ${visit.title}${clinicianSuffix}`, '');
      if (visit.highlights.length) {
        for (const item of visit.highlights) {
          lines.push(`- ${item}`);
        }
      } else {
        lines.push('- Visit record captured (open full record for raw text).');
      }
      lines.push('');
    }
  }

  lines.push('## Doctor-Visit Prep Questions', '');
  for (let index = 0; index < brief.visitPrepQuestions.length; index += 1) {
    const q = brief.visitPrepQuestions[index];
    lines.push(`${index + 1}. **[${q.priority.toUpperCase()} · ${q.category}]** ${q.question}`);
  }
  lines.push('');

  return `${lines.join('\n')}`;
}

function collectDistinctPatients(cards = [], recordsById = new Map()) {
  const seen = new Map();
  for (const card of cards) {
    const record = recordsById.get(card.id) || {};
    const patient = card.patient || record.patient || {};
    const key = patient.key || patient.label || '';
    if (!key || seen.has(key)) continue;
    seen.set(key, {
      key: patient.key || '',
      label: patient.label || patient.name || '',
    });
  }
  return [...seen.values()];
}

function escapeTableCell(value = '') {
  return String(value || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function firstLine(text = '') {
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
}

function matchLineField(text = '', pattern) {
  const match = String(text || '').match(pattern);
  return match ? match[1].replace(/\s+/g, ' ').trim() : '';
}
