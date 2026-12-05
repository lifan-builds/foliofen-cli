// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_SRC_HOSTS = new Set([
  'github.com',
  'raw.githubusercontent.com',
  'registry.npmjs.org',
  'mychart.example.org',
]);

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else if (/\.(?:m?js|cjs)$/.test(entry.name)) results.push(full);
  }
  return results;
}

test('local-first invariant: src/ contains no telemetry, backend, or LLM API hosts', () => {
  for (const filePath of walkFiles(path.join(REPO_ROOT, 'src'))) {
    const text = readFileSync(filePath, 'utf8');
    const urls = text.match(/https?:\/\/[A-Za-z0-9.-]+/g) || [];
    for (const url of urls) {
      const host = new URL(url).hostname;
      assert.ok(
        ALLOWED_SRC_HOSTS.has(host),
        `Unexpected external host ${host} in ${path.relative(REPO_ROOT, filePath)}`,
      );
    }
  }
});

test('no private profile, store, or .env files are tracked in git', () => {
  const tracked = execFileSync('git', ['-C', REPO_ROOT, 'ls-files'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  for (const rel of tracked) {
    assert.ok(rel !== '.env' && !rel.startsWith('.env.local'), `Tracked env file: ${rel}`);
    assert.ok(!rel.startsWith('.awesome-mychart/'), `Tracked record store: ${rel}`);
    assert.ok(!rel.startsWith('browser_profiles/'), `Tracked browser profile: ${rel}`);
  }
});

test('AGENTS.md preserves lifan-builds agent notice', () => {
  const agentsMd = readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.ok(agentsMd.startsWith('<!-- lifan-builds:agent-notice -->'));
  assert.ok(agentsMd.includes('<!-- /lifan-builds:agent-notice -->'));
});
