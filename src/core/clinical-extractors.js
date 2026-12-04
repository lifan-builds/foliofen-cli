// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { normalizeClinicalDateForRange } from './clinical-dates.js';
import { getRecordDisplayText } from './record-browser.js';

const CONDITION_SECTION_HEADING = /^(?:(?:current|active)\s+)?(?:health issues?|problems?|problem list|conditions?|diagnos(?:is|es))\s*:?\s*$/i;
const CONDITION_SECTION_INLINE = /^(?:(?:current|active)\s+)?(?:health issues?|problems?|problem list|conditions?|diagnos(?:is|es))\s*:\s*(.+)$/i;
const NON_CONDITION_SECTION_HEADING = /^(?:(?:active|current|known|drug|food|environmental)\s+)?(?:allerg(?:y|ies)|immunizations?|vaccin(?:e|ations?)|medications?|preventive care|health maintenance|care gaps?|family history|social history|surgical history|procedures?|vitals?|vital signs?|tobacco|smoking status|advance directives?|lab results?|test results?)\s*:?\s*$/i;
const NON_CONDITION_INLINE = /^(?:(?:active|current|known|drug|food|environmental)\s+)?(?:allerg(?:y|ies)|immunizations?|vaccin(?:e|ations?)|medications?|preventive care|health maintenance|care gaps?|family history|social history|surgical history|vitals?|vital signs?)\s*:\s*.+$/i;
const NON_CONDITION_TITLE = /\b(?:allerg(?:y|ies)|immunizations?|vaccin(?:e|ations?)|medications?|preventive care|health maintenance|family history|social history|vitals?)\b/i;
const CONDITION_TITLE = /\b(?:health issues?|active problems?|problem list|conditions?|diagnos(?:is|es))\b/i;

const DOSE_START_REGEX = /\b\d+(?:\.\d+)?(?:\s*[-/]\s*\d+(?:\.\d+)?)?\s*(?:mg|mcg|ug|µg|μg|g|ml|l|iu|units?|meq|%|actuations?)\b/i;
const MED_NOISE_PHRASES_REGEX = /\b(?:extended|delayed|sustained|controlled|immediate)[- ]release\b/gi;
const MED_NOISE_WORDS_REGEX = /\b(?:er|xr|sr|cr|dr|la|xl|ec|ir|hfa|hcl|hydrochloride|sodium|potassium|calcium|maleate|tartrate|succinate|mesylate|besylate|fumarate|sulfate|sulphate|acetate|citrate|phosphate|monohydrate|dihydrate|trihydrate|nitrate|bromide|chloride|disodium|oral|topical|ophthalmic|otic|nasal|inhaled|subcutaneous|intramuscular|intravenous|rectal|vaginal|transdermal|sublingual|buccal|tablets?|tabs?|capsules?|caps?|caplets?|solution|suspension|syrup|elixir|cream|ointment|gel|lotion|patch|inhaler|spray|drops?|powder|injection|pen|syringe|lozenge|chewable|film|coated|po|iv|im|sq|sc|prn|daily|twice|once|bid|tid|qid|qhs|nightly|weekly)\b/gi;

export function extractMedicationsSummary({
  cards = [],
  recordsById = new Map(),
  activeOnly = false,
} = {}) {
  const medications = [];
  const seenKeys = new Set();
  const medCards = [];

  for (let index = 0; index < cards.length; index += 1) {
    const card = cards[index];
    const record = recordsById.get(card.id) || {};
    if ((card.category || record.category) !== 'medications') continue;
    const text = getRecordDisplayText(record, card);
    const startedDate = matchLineField(text, /\bStarted taking\s+([A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})/i);
    const prescribedDate = matchLineField(text, /\bPrescribed\s+([A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})/i);
    const date = card.date || record.date || startedDate || prescribedDate || '';
    medCards.push({
      index,
      card,
      record,
      text,
      startedDate,
      prescribedDate,
      date,
      dateIso: normalizeClinicalDateForRange(date),
    });
  }

  const hasMedicationRecords = medCards.length > 0;
  medCards.sort((a, b) => (b.dateIso || '').localeCompare(a.dateIso || '') || a.index - b.index);

  for (const entry of medCards) {
    const { card, record, text, startedDate, prescribedDate, date, dateIso } = entry;
    const name = String(card.title || record.title || firstLine(text) || '').trim();
    if (!name) continue;
    const commonName = matchLineField(text, /\bCommonly known as:\s*([^\n.]+)/i);
    const key = canonicalMedicationKey(name);
    const commonKey = commonName ? canonicalMedicationKey(commonName) : '';
    if ((key && seenKeys.has(key)) || (commonKey && seenKeys.has(commonKey))) continue;
    if (key) seenKeys.add(key);
    if (commonKey) seenKeys.add(commonKey);

    const status = /\b(?:discontinued|stopped taking|ended|inactive)\b/i.test(text)
      ? 'discontinued'
      : 'active';
    if (activeOnly && status !== 'active') continue;

    const instructions = matchLineField(text, /\b(Take\s+[^.\n]+(?:\.)?)/i)
      || matchLineField(text, /\bInstructions?\s*:\s*([^\n]+)/i);

    medications.push({
      name,
      commonName,
      instructions,
      status,
      startedDate,
      prescribedDate,
      date,
      dateIso,
      source: 'medications-record',
      recordId: card.id || record.id || '',
    });
  }

  if (!hasMedicationRecords) {
    for (const card of cards) {
      const record = recordsById.get(card.id) || {};
      if (!['visits', 'health-summary'].includes(card.category || record.category)) continue;
      const text = getRecordDisplayText(record, card);
      const embedded = extractEmbeddedMedications(text);
      for (const item of embedded) {
        const key = canonicalMedicationKey(item);
        if (!key || seenKeys.has(key)) continue;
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

export function canonicalMedicationKey(name = '') {
  const withoutParens = String(name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!withoutParens) return '';

  const doseMatch = withoutParens.match(DOSE_START_REGEX);
  const head = doseMatch && doseMatch.index > 0
    ? withoutParens.slice(0, doseMatch.index)
    : withoutParens;

  const cleaned = head
    .replace(MED_NOISE_PHRASES_REGEX, ' ')
    .replace(MED_NOISE_WORDS_REGEX, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  if (cleaned) return cleaned;
  return withoutParens.replace(/[^a-z0-9]+/g, ' ').trim();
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
    if (/^(?:active health issues|current health issues|health issues|problem list|health summary|active problems|current problems|diagnoses|allergies|immunizations|vaccines|medications|preventive care|health maintenance|none|no known|no active|nothing to show|synthetic example only|last updated|updated|reviewed)\b/i.test(cleaned)) {
      return;
    }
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
    const recordType = card.recordType || record.recordType || '';
    const title = String(card.title || record.title || '').trim();
    const text = getRecordDisplayText(record, card);
    const date = card.date || record.date || '';
    const recordId = card.id || record.id || '';

    if (['health-summary', 'conditions', 'problems'].includes(category)) {
      const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
      const hasExplicitSections = lines.some((line) => (
        CONDITION_SECTION_HEADING.test(line)
        || CONDITION_SECTION_INLINE.test(line)
        || NON_CONDITION_SECTION_HEADING.test(line)
        || NON_CONDITION_INLINE.test(line)
      ));
      const titleIsNonCondition = NON_CONDITION_TITLE.test(title) || NON_CONDITION_TITLE.test(recordType);
      const titleIsCondition = ['conditions', 'problems'].includes(category)
        || recordType === 'problem-list'
        || CONDITION_TITLE.test(title);

      let inConditionSection = titleIsNonCondition
        ? false
        : (titleIsCondition || !hasExplicitSections);

      for (const line of lines) {
        if (CONDITION_SECTION_HEADING.test(line)) {
          inConditionSection = true;
          continue;
        }
        const inlineCondition = line.match(CONDITION_SECTION_INLINE);
        if (inlineCondition) {
          for (const part of inlineCondition[1].split(/;\s*/)) {
            addCondition(part, { date, recordId, source: 'health-summary' });
          }
          inConditionSection = false;
          continue;
        }
        if (NON_CONDITION_SECTION_HEADING.test(line) || NON_CONDITION_INLINE.test(line)) {
          inConditionSection = false;
          continue;
        }
        if (line === title) continue;
        if (!inConditionSection) continue;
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

function firstLine(text = '') {
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
}

function matchLineField(text = '', pattern) {
  const match = String(text || '').match(pattern);
  return match ? match[1].replace(/\s+/g, ' ').trim() : '';
}
