// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { normalizeClinicalDateForRange } from './clinical-dates.js';
import { getPatientIdentityKey } from './identity.js';
import { getRecordDisplayText } from './record-browser.js';

const OUT_OF_RANGE_FLAGS = new Set(['high', 'low', 'abnormal', 'critical', 'positive', 'detected']);

const LAB_NUMBER_SOURCE = '[-+]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';
const LAB_UNIT_TOKEN_SOURCE = '(?:\\d+[*^eE]\\d+\\/[A-Za-z0-9%/*^.\\-µμ]{1,16}|[A-Za-z%/µμ][A-Za-z0-9%/*^.\\-µμ]{0,20})';

const TABULAR_LAB_REGEX = new RegExp(
  `^([A-Za-z][A-Za-z0-9 (),/+\\-µμ]{1,60}?)\\s+([<>]=?\\s*${LAB_NUMBER_SOURCE}|${LAB_NUMBER_SOURCE})(?:\\s+(High|Low|Abnormal|Critical))?(?:\\s+(${LAB_UNIT_TOKEN_SOURCE}))?\\s+((?:${LAB_NUMBER_SOURCE})\\s*[-–]\\s*(?:${LAB_NUMBER_SOURCE})(?:\\s*${LAB_UNIT_TOKEN_SOURCE})?|[<>]=?\\s*(?:${LAB_NUMBER_SOURCE})(?:\\s*${LAB_UNIT_TOKEN_SOURCE})?)$`,
  'i',
);

const LAB_VALUE_TOKEN_REGEX = new RegExp(
  `^([<>]=?)?\\s*(${LAB_NUMBER_SOURCE})(?:\\s+(\\d+[*^eE]\\d+\\s*\\/[A-Za-z0-9%/*^.\\-µμ]{1,16})|\\s*([A-Za-z%/µμ][A-Za-z0-9%/*^.\\- µμ]{0,24}))?$`,
);

const SPAN_RANGE_REGEX = new RegExp(`^\\s*(${LAB_NUMBER_SOURCE})\\s*[-–]\\s*(${LAB_NUMBER_SOURCE})`);
const UPPER_RANGE_REGEX = new RegExp(`^\\s*(<=?)\\s*(${LAB_NUMBER_SOURCE})`);
const LOWER_RANGE_REGEX = new RegExp(`^\\s*(>=?)\\s*(${LAB_NUMBER_SOURCE})`);
const REF_UNITS_REGEX = new RegExp(
  `${LAB_NUMBER_SOURCE}\\s*(?:[-–]\\s*${LAB_NUMBER_SOURCE})?\\s+(${LAB_UNIT_TOKEN_SOURCE})\\s*$`,
);

export function extractLabTrends({
  cards = [],
  recordsById = new Map(),
  analyte = '',
  onlyOutOfRange = false,
} = {}) {
  const byPatientAndAnalyte = new Map();
  const analyteNeedle = String(analyte || '').trim().toLowerCase();

  for (const card of cards) {
    const record = recordsById.get(card.id) || {};
    if ((card.category || record.category) !== 'test-results') continue;
    const patient = {
      key: record.patient?.key || card.patient?.key || '',
      label: record.patient?.label || card.patient?.label || record.patient?.name || card.patient?.name || '',
    };
    const patientIdentity = getPatientIdentityKey(patient);
    const rawDate = record.date || card.date || '';
    const dateIso = normalizeClinicalDateForRange(rawDate);
    const observations = extractRecordLabObservations(card, record, { rawDate, dateIso });
    for (const obs of observations) {
      if (analyteNeedle && !obs.analyte.toLowerCase().includes(analyteNeedle)) continue;
      const seriesKey = JSON.stringify([patientIdentity, obs.analyteKey]);
      if (!byPatientAndAnalyte.has(seriesKey)) {
        byPatientAndAnalyte.set(seriesKey, { patient, observations: [] });
      }
      byPatientAndAnalyte.get(seriesKey).observations.push(obs);
    }
  }

  const series = [];
  for (const entry of byPatientAndAnalyte.values()) {
    const sorted = entry.observations
      .slice()
      .sort((a, b) => (a.dateIso || '').localeCompare(b.dateIso || '') || String(a.recordId).localeCompare(String(b.recordId)));
    const deduped = [];
    const seenDayVal = new Set();
    for (const obs of sorted) {
      const key = `${obs.dateIso || obs.date}|${obs.value}|${normalizeLabUnit(obs.units)}|${obs.flag}`;
      if (seenDayVal.has(key)) continue;
      seenDayVal.add(key);
      deduped.push(obs);
    }
    if (!deduped.length) continue;

    const first = deduped[0];
    const previous = deduped.length >= 2 ? deduped[deduped.length - 2] : null;
    const latest = deduped[deduped.length - 1];
    const hasNumericPair = Boolean(
      previous
      && latest.numericValue !== null
      && previous.numericValue !== null
      && unitsAreCompatible(latest.units, previous.units),
    );
    const deltaFromPrevious = hasNumericPair
      ? roundLabNumber(latest.numericValue - previous.numericValue)
      : null;
    const hasFirstPair = Boolean(
      deduped.length >= 2
      && latest.numericValue !== null
      && first.numericValue !== null
      && unitsAreCompatible(latest.units, first.units),
    );
    const deltaFromFirst = hasFirstPair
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
      const sameDisplay = latest.value === previous.value && unitsAreCompatible(latest.units, previous.units);
      direction = sameDisplay ? 'stable' : 'changed';
      arrow = sameDisplay ? '→' : '↔';
    }

    const outOfRange = Boolean(latest.outOfRange);
    if (onlyOutOfRange && !outOfRange) continue;

    series.push({
      patient: entry.patient,
      analyte: latest.analyte,
      analyteKey: latest.analyteKey,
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

export function parseLabComponentsFromLines(lines = [], fallbackName = '') {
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

    const reference = line.match(/^(?:normal range|normal value|reference range|ref range|standard range|std range)\s*:?\s*(.+)$/i);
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

export function parseTabularLabLine(line = '') {
  const match = String(line || '').match(TABULAR_LAB_REGEX);
  if (!match) return null;
  const name = match[1].trim();
  if (!isCandidateComponentName(name)) return null;
  const rawNum = match[2].replace(/\s+/g, '');
  const compMatch = rawNum.match(/^(<=|>=|<|>)(.+)$/);
  const comparator = compMatch ? compMatch[1] : '';
  const numStr = compMatch ? compMatch[2] : rawNum;
  const numericValue = parseLabNumber(numStr);
  return {
    name,
    value: numStr,
    numericValue,
    comparator,
    units: (match[4] || '').trim(),
    referenceRange: (match[5] || '').trim(),
    flag: match[3] ? titleCaseFlag(match[3]) : '',
  };
}

export function parseLabValueTokens(raw = '') {
  const cleaned = String(raw || '').replace(/\.$/, '').trim();
  const flagMatch = cleaned.match(/\b(Critical|High|Low|Abnormal|Normal|Positive|Negative|Detected|Not detected)\b/i);
  const flag = flagMatch ? titleCaseFlag(flagMatch[1]) : '';
  const withoutFlag = flagMatch
    ? `${cleaned.slice(0, flagMatch.index)} ${cleaned.slice(flagMatch.index + flagMatch[0].length)}`.replace(/\s+/g, ' ').trim()
    : cleaned;

  const numMatch = withoutFlag.match(LAB_VALUE_TOKEN_REGEX);
  if (numMatch) {
    const numericValue = parseLabNumber(numMatch[2]);
    return {
      comparator: numMatch[1] || '',
      value: numMatch[2],
      numericValue,
      units: (numMatch[3] || numMatch[4] || '').trim(),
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

export function evaluateLabRange({ numericValue, comparator = '', referenceRange = '', explicitFlag = '' }) {
  const normalizedFlag = String(explicitFlag || '').trim();
  const lower = normalizedFlag.toLowerCase();
  if (OUT_OF_RANGE_FLAGS.has(lower)) {
    return { flag: normalizedFlag, outOfRange: true };
  }
  if (['normal', 'negative', 'not detected'].includes(lower)) {
    return { flag: lower === 'normal' ? '' : normalizedFlag, outOfRange: false };
  }

  if (numericValue === null || !Number.isFinite(numericValue) || !referenceRange) {
    return { flag: '', outOfRange: false };
  }

  const span = String(referenceRange).match(SPAN_RANGE_REGEX);
  if (span) {
    const min = parseLabNumber(span[1]);
    const max = parseLabNumber(span[2]);
    if (min !== null && max !== null) {
      if (!comparator) {
        if (numericValue < min) return { flag: 'Low', outOfRange: true };
        if (numericValue > max) return { flag: 'High', outOfRange: true };
        return { flag: '', outOfRange: false };
      }
      if (comparator === '<' && numericValue <= min) return { flag: 'Low', outOfRange: true };
      if (comparator === '<=' && numericValue < min) return { flag: 'Low', outOfRange: true };
      if (comparator === '>' && numericValue >= max) return { flag: 'High', outOfRange: true };
      if (comparator === '>=' && numericValue > max) return { flag: 'High', outOfRange: true };
      return { flag: '', outOfRange: false };
    }
  }

  const upper = String(referenceRange).match(UPPER_RANGE_REGEX);
  if (upper) {
    const max = parseLabNumber(upper[2]);
    if (max !== null) {
      const strictUpper = upper[1] === '<';
      if (!comparator) {
        const violated = strictUpper ? numericValue >= max : numericValue > max;
        return violated ? { flag: 'High', outOfRange: true } : { flag: '', outOfRange: false };
      }
      if (comparator === '>') {
        if (numericValue >= max) return { flag: 'High', outOfRange: true };
      } else if (comparator === '>=') {
        const violated = strictUpper ? numericValue >= max : numericValue > max;
        if (violated) return { flag: 'High', outOfRange: true };
      }
      return { flag: '', outOfRange: false };
    }
  }

  const lowerBound = String(referenceRange).match(LOWER_RANGE_REGEX);
  if (lowerBound) {
    const min = parseLabNumber(lowerBound[2]);
    if (min !== null) {
      const strictLower = lowerBound[1] === '>';
      if (!comparator) {
        const violated = strictLower ? numericValue <= min : numericValue < min;
        return violated ? { flag: 'Low', outOfRange: true } : { flag: '', outOfRange: false };
      }
      if (comparator === '<') {
        if (numericValue <= min) return { flag: 'Low', outOfRange: true };
      } else if (comparator === '<=') {
        const violated = strictLower ? numericValue <= min : numericValue < min;
        if (violated) return { flag: 'Low', outOfRange: true };
      }
      return { flag: '', outOfRange: false };
    }
  }

  return { flag: '', outOfRange: false };
}

export function normalizeLabUnit(unit = '') {
  return String(unit || '')
    .trim()
    .replace(/[µμ]/g, 'u')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function unitsAreCompatible(unitA = '', unitB = '') {
  const a = normalizeLabUnit(unitA);
  const b = normalizeLabUnit(unitB);
  if (!a && !b) return true;
  return a === b;
}

function parseLabNumber(raw = '') {
  const num = Number(String(raw || '').replace(/,/g, ''));
  return Number.isFinite(num) ? num : null;
}

function extractUnitsFromReferenceRange(referenceRange = '') {
  const spanUnits = String(referenceRange || '').match(REF_UNITS_REGEX);
  return spanUnits ? spanUnits[1].trim() : '';
}

function isLabMetadataLine(line = '') {
  return /^(?:final result|results?|test results?|result value ref range|component|source visit note|lab|procedure|imaging|collected|collected on|collection date|collection time|resulted|resulted on|result date|synthetic example only)\b/i
    .test(line)
    || /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},\s+\d{4}\b/i.test(line);
}

function isCandidateComponentName(line = '') {
  const value = String(line || '').trim();
  if (!/[A-Za-z]/.test(value)) return false;
  if (value.length < 2 || value.length > 100) return false;
  if (value.includes(':')) return false;
  if (/^(?:normal|abnormal|high|low|critical|positive|negative|detected|not detected)$/i.test(value)) return false;
  if (/\b(?:your value|normal range|normal value|reference range|ref range|standard range|std range|collected on|resulted on|sourceUrl)\b/i.test(value)) return false;
  if (/\.$/.test(value)) return false;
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
