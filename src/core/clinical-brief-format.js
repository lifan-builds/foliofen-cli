// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { getPatientIdentityKey } from './identity.js';

export function formatLabTrendsMarkdownTable(labTrends = [], scopedPatients = []) {
  if (!labTrends.length) {
    return 'No structured lab trend components matched the selected window.';
  }
  const patients = new Map();
  for (const patient of [...scopedPatients, ...labTrends.map((trend) => trend.patient)]) {
    if (patient) patients.set(getPatientIdentityKey(patient), patient);
  }
  const labelCounts = new Map();
  for (const { label } of patients.values()) {
    labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
  }
  const showPatient = patients.size > 1;
  const header = [
    `| ${showPatient ? 'Patient | ' : ''}Analyte | Latest | Reference Range | Flag | Prior | Delta | Trend | Points |`,
    `| ${showPatient ? '--- | ' : ''}--- | --- | --- | --- | --- | --- | --- | --- |`,
  ];
  const rows = labTrends.map((trend) => {
    const { key, label } = trend.patient || {};
    const patientLabel = label && key && labelCounts.get(label) > 1 ? `${label} (${key})` : label || key || 'Unknown';
    const patientCell = showPatient ? `${escapeTableCell(patientLabel)} | ` : '';
    const latestUnits = trend.latest.units || trend.units || '';
    const latestUnitSuffix = latestUnits ? ` ${latestUnits}` : '';
    const latestDate = trend.latest.dateIso || trend.latest.date || '';
    const latestCell = `${escapeTableCell(`${trend.latest.value}${latestUnitSuffix}`)}${latestDate ? ` (${escapeTableCell(latestDate)})` : ''}`;
    const refCell = escapeTableCell(trend.referenceRange || '—');
    const flagCell = trend.outOfRange
      ? `**${escapeTableCell(trend.latest.flag || 'Abnormal')}**`
      : escapeTableCell(trend.latest.flag || 'Normal');
    const prevUnits = trend.previous ? (trend.previous.units || trend.units || '') : '';
    const prevUnitSuffix = prevUnits ? ` ${prevUnits}` : '';
    const prevDate = trend.previous ? (trend.previous.dateIso || trend.previous.date || '') : '';
    const priorCell = trend.previous
      ? `${escapeTableCell(`${trend.previous.value}${prevUnitSuffix}`)}${prevDate ? ` (${escapeTableCell(prevDate)})` : ''}`
      : '—';
    const deltaCell = escapeTableCell(trend.formattedDelta || '—');
    const trendCell = `${trend.arrow} ${trend.direction}`;
    return `| ${patientCell}${escapeTableCell(trend.analyte)} | ${latestCell} | ${refCell} | ${flagCell} | ${priorCell} | ${deltaCell} | ${trendCell} | ${trend.observationCount} |`;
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
    formatLabTrendsMarkdownTable(brief.labTrends, brief.scope.patients),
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

function escapeTableCell(value = '') {
  return String(value || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}
