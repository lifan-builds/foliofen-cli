// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { hasStoredVisitNoteSubstance } from './clinical-record-quality.js';
import { normalizeClinicalDateForRange } from './clinical-dates.js';

export function createRecordBrowserState({
    cards = [],
    records = [],
    query = '',
    patientKey = '',
    category = '',
    selectedRecordId = '',
    limit = 80,
} = {}) {
    const sortedCards = [...cards]
        .map((card) => ({ card, time: parseRecordDate(card) }))
        .sort((a, b) => b.time - a.time
            || String(b.card.extractedAt || '').localeCompare(String(a.card.extractedAt || '')))
        .map(({ card }) => card);
    const recordsById = records instanceof Map
        ? records
        : new Map(records.map((record) => [record.id, record]));
    const normalizedQuery = String(query || '').trim().toLowerCase();
    const matchingCards = sortedCards.filter((card) => (
        (!patientKey || card.patient?.key === patientKey)
        && (!category || card.category === category)
        && matchesRecordQuery(card, recordsById.get(card.id), normalizedQuery)
    ));
    const filteredCards = matchingCards.slice(0, limit);
    const nextSelectedRecordId = filteredCards.some((card) => card.id === selectedRecordId)
        ? selectedRecordId
        : filteredCards[0]?.id || '';

    return {
        cards: sortedCards,
        recordsById,
        filteredCards,
        selectedRecordId: nextSelectedRecordId,
        selectedCard: sortedCards.find((card) => card.id === nextSelectedRecordId) || null,
        selectedRecord: recordsById.get(nextSelectedRecordId) || null,
        totalMatchingCount: matchingCards.length,
        isLimited: matchingCards.length > filteredCards.length,
        countLabel: `${matchingCards.length}/${sortedCards.length}`,
    };
}

export function labelize(value) {
    return String(value || '')
        .split('-')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

export function summarizeRecordDisplayQuality(card = {}, record = {}) {
    const item = { ...card, ...record };
    const flags = [];
    const displayText = getRecordDisplayText(record || item, card);
    const rawText = String(item.rawText || item.clinicalText || '');

    if (!item.date) flags.push('missing date');
    if (!item.patient?.key && !item.patient?.label) flags.push('missing patient');
    if (!item.sourceUrl) flags.push('missing source');
    if (!displayText && !item.snippet) flags.push('empty preview');
    if (item.category === 'visits'
        && (item.recordType === 'visit-note' || /\/app\/visits\/note\b/i.test(String(item.sourceUrl || '')))
    ) {
        const text = [item.title, item.summary, item.snippet, displayText, item.sourceText].filter(Boolean).join('\n');
        if (!hasStoredVisitNoteSubstance(text)) flags.push('note substance unclear');
    }
    if (item.category === 'test-results'
        && rawText
        && !/\b(?:your value is|value\s*[<>]?\d|value\s*(?:negative|positive|present|none seen|clear|straw)|high|low|abnormal|normal range|normal value)\b/i.test(rawText)) {
        flags.push('value not obvious');
    }

    return {
        level: flags.length ? 'review' : 'clean',
        label: flags.length ? `${flags.length} issue${flags.length === 1 ? '' : 's'}` : 'Clean',
        flags,
    };
}

export function getRecordDisplayText(record = {}, card = {}) {
    const isVisitNote = (record?.category || card?.category) === 'visits'
        && (
            (record?.recordType || card?.recordType) === 'visit-note'
            || /\/app\/visits\/note\b/i.test(String(record?.sourceUrl || card?.sourceUrl || ''))
        );
    if (isVisitNote) {
        return String(record?.clinicalText || record?.summary || record?.rawText || card?.snippet || '');
    }
    return String(record?.rawText || record?.summary || card?.snippet || '');
}

function parseRecordDate(card) {
    const clinicalDate = normalizeClinicalDateForRange(card.date || '');
    if (clinicalDate) return Date.parse(`${clinicalDate}T00:00:00.000Z`);
    const timestamp = Date.parse(card.date || card.extractedAt || '');
    return Number.isNaN(timestamp) ? 0 : timestamp;
}

function matchesRecordQuery(card, record, query) {
    if (!query) return true;
    return [
        card.patient?.label,
        card.title,
        card.category,
        card.date,
        card.snippet,
        record?.clinicalText,
        record?.rawText,
        record?.sourceText,
    ].join(' ').toLowerCase().includes(query);
}
