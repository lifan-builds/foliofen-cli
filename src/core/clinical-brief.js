// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { normalizeClinicalDateForRange } from './clinical-dates.js';
import {
  formatClinicalBriefMarkdown,
  formatLabTrendsMarkdownTable,
} from './clinical-brief-format.js';
import {
  extractConditionsSummary,
  extractMedicationsSummary,
  extractVisitsDigest,
} from './clinical-extractors.js';
import { extractLabTrends } from './lab-trends.js';
import {
  loadScopedClinicalRecords,
  normalizeSourceHost,
} from './record-exports.js';

export const CLINICAL_BRIEF_ATTRIBUTION = 'Based on Foliofen CLI by lifan-builds (https://github.com/lifan-builds/foliofen-cli)';
export const CLINICAL_BRIEF_DISCLAIMER = 'For informational and visit-preparation use only. This is not medical advice.';

export {
  extractConditionsSummary,
  extractLabTrends,
  extractMedicationsSummary,
  extractVisitsDigest,
  formatClinicalBriefMarkdown,
  formatLabTrendsMarkdownTable,
};

export async function buildClinicalBrief(options = {}) {
  const {
    demo = false,
    days,
    patient = '',
    patientLabelExact = '',
    patientKey = '',
    sourceHost = '',
  } = options;

  const scoped = await loadScopedClinicalRecords(options);
  const matchingCards = scoped.cards;
  const recordsById = scoped.recordsById;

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
    generatedAt: scoped.generatedAt,
    demo: Boolean(demo),
    disclaimer: CLINICAL_BRIEF_DISCLAIMER,
    attribution: CLINICAL_BRIEF_ATTRIBUTION,
    scope: {
      sourceFormat: scoped.sourceFormat,
      patientFilter: patientLabelExact || patient || patientKey || '',
      sourceHost: normalizeSourceHost(sourceHost),
      days: days !== undefined && days !== null ? Math.floor(Number(days)) : null,
      startDate: scoped.startDate,
      endDate: scoped.endDate,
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
    const latestUnits = trend.latest.units || trend.units || '';
    const latestUnit = latestUnits ? ` ${latestUnits}` : '';
    const latestValueLabel = `${trend.latest.value}${latestUnit}`;
    const flagLabel = trend.latest.flag || 'Out of range';
    const rangeClause = trend.referenceRange ? `; reference ${trend.referenceRange}` : '';
    const dateClause = trend.latest.dateIso || trend.latest.date || 'latest result';

    if (trend.previous) {
      const prevUnits = trend.previous.units || trend.units || '';
      const prevUnit = prevUnits ? ` ${prevUnits}` : '';
      const prevValueLabel = `${trend.previous.value}${prevUnit}`;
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
    const latestUnits = trend.latest.units || trend.units || '';
    const latestUnit = latestUnits ? ` ${latestUnits}` : '';
    const prevUnits = trend.previous.units || trend.units || '';
    const prevUnit = prevUnits ? ` ${prevUnits}` : '';
    const dateClause = trend.latest.dateIso || trend.latest.date || 'latest result';
    const prevDate = trend.previous.dateIso || trend.previous.date || 'prior test';
    questions.push({
      id: nextId(),
      category: 'lab-trend',
      priority: 'medium',
      question: `${trend.analyte} moved back within reference range at ${trend.latest.value}${latestUnit} on ${dateClause} (from ${trend.previous.value}${prevUnit} on ${prevDate}). Should we continue the current plan unchanged?`,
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
