#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REQUIRED_LEGAL_FILES = [
  'LICENSE',
  'CLA.md',
  'ATTRIBUTION.md',
  'TRADEMARKS.md',
  'NOTICE',
];
const REQUIRED_PACKAGE_FILES = [
  'LICENSE',
  'ATTRIBUTION.md',
  'TRADEMARKS.md',
  'NOTICE',
];
const SOURCE_FILE_PATTERN = /\.(?:[cm]?js|[cm]?ts|sh)$/;

const errors = [];

for (const rel of REQUIRED_LEGAL_FILES) {
  if (!existsSync(path.join(ROOT, rel))) {
    errors.push(`Missing required legal file: ${rel}`);
  }
}

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
if (pkg.license !== 'AGPL-3.0-only') {
  errors.push(`package.json license must be AGPL-3.0-only (found ${JSON.stringify(pkg.license)})`);
}
const shippedFiles = new Set(Array.isArray(pkg.files) ? pkg.files : []);
for (const rel of REQUIRED_PACKAGE_FILES) {
  if (!shippedFiles.has(rel)) {
    errors.push(`package.json files missing required legal file: ${rel}`);
  }
}

const trackedFiles = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);

let checkedFiles = 0;
for (const rel of trackedFiles) {
  if (!SOURCE_FILE_PATTERN.test(rel)) continue;
  const absPath = path.join(ROOT, rel);
  if (!existsSync(absPath)) continue;
  checkedFiles += 1;
  const head = readFileSync(absPath, 'utf8').slice(0, 320);
  if (!head.includes('SPDX-License-Identifier: AGPL-3.0-only')) {
    errors.push(`Missing AGPL-3.0-only SPDX header: ${rel}`);
  }
  if (!head.includes('ATTRIBUTION.md')) {
    errors.push(`Missing Section 7 ATTRIBUTION.md notice: ${rel}`);
  }
}

if (checkedFiles === 0) {
  errors.push('No tracked source files found to audit.');
}

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`ERROR: ${err}`);
  }
  process.exit(1);
}

console.log(
  `Legal audit passed: ${REQUIRED_LEGAL_FILES.length} legal files verified, ${checkedFiles} tracked source files carry AGPL-3.0-only + Section 7 ATTRIBUTION.md headers.`,
);
