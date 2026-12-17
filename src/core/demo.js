// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { buildAgentJsonlExport } from './agent-jsonl-export.js';

export const DEMO_GENERATED_AT = '2026-01-15T12:00:00.000Z';

export function buildSyntheticDemo() {
  const patient = { key: 'synthetic-demo-patient', label: 'Synthetic Demo Patient' };
  const records = [
    {
      id: 'synthetic-result-1',
      patient,
      category: 'test-results',
      recordType: 'test-result',
      title: 'Synthetic Lab Panel',
      date: '2026-01-15',
      rawText: 'Synthetic example only. Sample value: 7.2 units.',
      sourceUrl: 'https://mychart.example.org/mychart/app/test-results/details?synthetic=1',
      extractedAt: DEMO_GENERATED_AT,
    },
    {
      id: 'synthetic-visit-1',
      patient,
      category: 'visits',
      recordType: 'visit-note',
      title: 'Synthetic Follow-up Note',
      date: '2026-01-14',
      clinicalText: 'Synthetic example only. The care plan was reviewed.',
      rawText: 'Synthetic example only. The care plan was reviewed.',
      sourceUrl: 'https://mychart.example.org/mychart/app/visits/note?synthetic=1',
      extractedAt: DEMO_GENERATED_AT,
    },
  ];
  const cards = records.map((record) => ({
    id: record.id,
    patient: record.patient,
    category: record.category,
    recordType: record.recordType,
    title: record.title,
    date: record.date,
    sourceUrl: record.sourceUrl,
  }));
  const exported = buildAgentJsonlExport({
    cards,
    records,
    all: true,
    generatedAt: DEMO_GENERATED_AT,
    filters: { demo: true },
  });

  return {
    records,
    cards,
    jsonl: exported.content,
    recordCount: exported.exportedCards.length,
    chunkCount: exported.chunkLines.length,
  };
}

export function buildSyntheticClinicalDemoStore() {
  const patient = { key: 'synthetic-demo-patient', label: 'Synthetic Demo Patient' };
  const records = [
    {
      id: 'synthetic-lab-2025-07-10',
      patient,
      category: 'test-results',
      recordType: 'test-result',
      title: 'Comprehensive Metabolic & Preventive Panel',
      date: '2025-07-10',
      rawText: [
        'Comprehensive Metabolic & Preventive Panel',
        'Collected on Jul 10, 2025 8:15 AM',
        'Hemoglobin A1c',
        'Normal range: 4.0 - 5.6 %',
        'Your value is 6.4 % High',
        'LDL Cholesterol',
        'Normal range: 0 - 99 mg/dL',
        'Your value is 142 mg/dL High',
        'TSH',
        'Normal range: 0.40 - 4.50 mIU/L',
        'Your value is 2.10 mIU/L',
      ].join('\n'),
      sourceUrl: 'https://mychart.example.org/mychart/app/test-results/details?synthetic=lab-1',
      extractedAt: DEMO_GENERATED_AT,
    },
    {
      id: 'synthetic-lab-2025-10-15',
      patient,
      category: 'test-results',
      recordType: 'test-result',
      title: 'Follow-up Lipid & Glycemic Panel',
      date: '2025-10-15',
      rawText: [
        'Follow-up Lipid & Glycemic Panel',
        'Collected on Oct 15, 2025 8:30 AM',
        'Hemoglobin A1c',
        'Normal range: 4.0 - 5.6 %',
        'Your value is 6.1 % High',
        'LDL Cholesterol',
        'Normal range: 0 - 99 mg/dL',
        'Your value is 118 mg/dL High',
        'Potassium',
        'Normal range: 3.5 - 5.1 mmol/L',
        'Your value is 4.2 mmol/L',
      ].join('\n'),
      sourceUrl: 'https://mychart.example.org/mychart/app/test-results/details?synthetic=lab-2',
      extractedAt: DEMO_GENERATED_AT,
    },
    {
      id: 'synthetic-lab-2026-01-15',
      patient,
      category: 'test-results',
      recordType: 'test-result',
      title: 'Quarterly Metabolic & Thyroid Panel',
      date: '2026-01-15',
      rawText: [
        'Quarterly Metabolic & Thyroid Panel',
        'Collected on Jan 15, 2026 8:05 AM',
        'Hemoglobin A1c',
        'Normal range: 4.0 - 5.6 %',
        'Your value is 5.8 % High',
        'LDL Cholesterol',
        'Normal range: 0 - 99 mg/dL',
        'Your value is 94 mg/dL',
        'TSH',
        'Normal range: 0.40 - 4.50 mIU/L',
        'Your value is 4.90 mIU/L High',
        'Potassium',
        'Normal range: 3.5 - 5.1 mmol/L',
        'Your value is 4.2 mmol/L',
      ].join('\n'),
      sourceUrl: 'https://mychart.example.org/mychart/app/test-results/details?synthetic=lab-3',
      extractedAt: DEMO_GENERATED_AT,
    },
    {
      id: 'synthetic-med-atorvastatin',
      patient,
      category: 'medications',
      recordType: 'medication',
      title: 'Atorvastatin 20 MG Oral Tablet',
      date: '2025-10-16',
      rawText: 'Atorvastatin 20 MG Oral Tablet\nCommonly known as: Lipitor\nTake 1 tablet by mouth daily.\nStarted taking Oct 16, 2025\nPrescribed Oct 16, 2025\nApproved by Alex Rivera, MD',
      summary: 'Atorvastatin 20 MG Oral Tablet — Take 1 tablet by mouth daily.',
      sourceUrl: 'https://mychart.example.org/mychart/app/medications?synthetic=med-1',
      extractedAt: DEMO_GENERATED_AT,
    },
    {
      id: 'synthetic-med-metformin',
      patient,
      category: 'medications',
      recordType: 'medication',
      title: 'Metformin HCl 500 MG Extended-Release Tablet',
      date: '2025-07-12',
      rawText: 'Metformin HCl 500 MG Extended-Release Tablet\nTake 1 tablet by mouth twice daily with meals.\nStarted taking Jul 12, 2025\nPrescribed Jul 12, 2025\nApproved by Alex Rivera, MD',
      summary: 'Metformin HCl 500 MG Extended-Release Tablet — Take 1 tablet by mouth twice daily with meals.',
      sourceUrl: 'https://mychart.example.org/mychart/app/medications?synthetic=med-2',
      extractedAt: DEMO_GENERATED_AT,
    },
    {
      id: 'synthetic-summary-conditions',
      patient,
      category: 'health-summary',
      recordType: 'problem-list',
      title: 'Active Health Issues',
      date: '2026-01-14',
      rawText: [
        'Active Health Issues',
        '- Prediabetes (Noted Jul 10, 2025)',
        '- Hyperlipidemia (Noted Jul 10, 2025)',
        '- Subclinical hypothyroidism monitoring (Noted Jan 14, 2026)',
      ].join('\n'),
      summary: 'Prediabetes; Hyperlipidemia; Subclinical hypothyroidism monitoring',
      sourceUrl: 'https://mychart.example.org/mychart/app/health-summary?synthetic=conditions',
      extractedAt: DEMO_GENERATED_AT,
    },
    {
      id: 'synthetic-visit-2025-10-15',
      patient,
      category: 'visits',
      recordType: 'visit-note',
      title: 'Internal Medicine Progress Note signed by Alex Rivera, MD',
      date: '2025-10-15',
      clinicalText: [
        'Internal Medicine Progress Note signed by Alex Rivera, MD at 10/15/2025 11:20 AM',
        'Subjective: Synthetic example only. Patient tolerating metformin ER well with daily brisk walking.',
        'Assessment and Plan:',
        '1. Prediabetes: Hemoglobin A1c improved from 6.4% to 6.1%. Continue metformin ER 500 mg twice daily.',
        '2. Hyperlipidemia: LDL remains elevated at 118 mg/dL. Start atorvastatin 20 mg nightly and recheck lipid panel in 3 months.',
      ].join('\n'),
      rawText: 'Synthetic example only. Started atorvastatin 20 mg nightly; continue metformin ER.',
      sourceUrl: 'https://mychart.example.org/mychart/app/visits/note?synthetic=visit-1',
      extractedAt: DEMO_GENERATED_AT,
    },
    {
      id: 'synthetic-visit-2026-01-14',
      patient,
      category: 'visits',
      recordType: 'visit-note',
      title: 'Primary Care Follow-up Note signed by Alex Rivera, MD',
      date: '2026-01-14',
      clinicalText: [
        'Primary Care Follow-up Note signed by Alex Rivera, MD at 01/14/2026 2:10 PM',
        'Subjective: Synthetic example only. No muscle aches on atorvastatin; reports mild winter fatigue.',
        'Assessment and Plan:',
        '1. Hyperlipidemia: Responding well to atorvastatin 20 mg daily; check fasting lipid panel tomorrow.',
        '2. Prediabetes: Continue nutrition plan and metformin ER; recheck Hemoglobin A1c tomorrow.',
        '3. Fatigue: Ordered screening TSH with morning lab draw.',
        'Follow-up: Return in 3 months to review repeat thyroid and A1c results.',
      ].join('\n'),
      rawText: 'Synthetic example only. Ordered morning A1c, lipid panel, and TSH; follow up in 3 months.',
      sourceUrl: 'https://mychart.example.org/mychart/app/visits/note?synthetic=visit-2',
      extractedAt: DEMO_GENERATED_AT,
    },
  ];
  const cards = records.map((record) => ({
    id: record.id,
    patient: record.patient,
    category: record.category,
    recordType: record.recordType,
    title: record.title,
    date: record.date,
    snippet: String(record.summary || record.clinicalText || record.rawText || '').slice(0, 500),
    sourceUrl: record.sourceUrl,
    extractedAt: record.extractedAt,
  }));

  return {
    generatedAt: DEMO_GENERATED_AT,
    sourceFormat: 'synthetic-demo',
    records,
    cards,
    syncMetadata: {
      lastDeepSyncAt: DEMO_GENERATED_AT,
      lastIncrementalExportAt: '',
    },
  };
}

export function formatSyntheticDemo() {
  const demo = buildSyntheticDemo();
  return [
    'foliofen-cli synthetic demo',
    'No network, login, browser profile, or patient data is used.',
    '',
    `Records: ${demo.recordCount}`,
    `JSONL chunks: ${demo.chunkCount}`,
    ...demo.cards.map((card) => `${card.date}\t${card.category}\t${card.title}`),
    '',
    'JSONL preview:',
    demo.jsonl,
  ].join('\n');
}
