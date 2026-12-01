// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { main, maybePrintUpdateNotice } from '../src/cli.mjs';
import {
  candidateVersionUrls,
  clearUpdateCheckCache,
  compareVersions,
  detectInstallKind,
  formatUpgradeCommand,
  getUpdateCheckCachePath,
  getUpdateStatus,
  GITHUB_PACKAGE_JSON_URL,
  isUpdateCheckDisabled,
  markUpdateNotified,
  PACKAGE_NAME,
  parseRemoteVersionPayload,
  parseVersionTuple,
  readUpdateCacheFile,
  runUpdate,
  UPDATE_CHECK_TTL_SECONDS,
  UPDATE_FAILURE_BACKOFF_SECONDS,
  UPDATE_NOTIFY_SNOOZE_SECONDS,
  writeUpdateCacheFile,
} from '../src/core/update.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function mockResponse(body, { status = 200 } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return text;
    },
  };
}

async function withLocalServer(handler, callback) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await callback(baseUrl);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('parseVersionTuple and compareVersions handle semver, v-prefixes, and prereleases', () => {
  assert.deepEqual(parseVersionTuple('0.1.2'), [0, 1, 2]);
  assert.deepEqual(parseVersionTuple('v0.1.10'), [0, 1, 10]);
  assert.deepEqual(parseVersionTuple('1.2'), [1, 2, 0]);
  assert.deepEqual(parseVersionTuple(''), [0, 0, 0]);
  assert.deepEqual(parseVersionTuple(null), [0, 0, 0]);

  assert.equal(compareVersions('0.1.10', '0.1.2'), 1);
  assert.equal(compareVersions('0.1.2', '0.1.2'), 0);
  assert.equal(compareVersions('0.1.2', '0.1.3'), -1);
  assert.equal(compareVersions('0.1.3', '0.1.3-beta.1'), 1);
  assert.equal(compareVersions('0.1.3-beta.1', '0.1.2'), 1);
  assert.equal(compareVersions('0.1.3-beta.1', '0.1.3'), -1);
});

test('getUpdateCheckCachePath targets ~/.cache/foliofen-cli/update-check.json', () => {
  const cachePath = getUpdateCheckCachePath({ homeDir: '/Users/demo' });
  assert.equal(cachePath, path.join('/Users/demo', '.cache', 'foliofen-cli', 'update-check.json'));
});

test('isUpdateCheckDisabled honors opt-out, CI, and NODE_TEST_CONTEXT flags', () => {
  assert.equal(isUpdateCheckDisabled({ env: {} }), false);
  assert.equal(isUpdateCheckDisabled({ env: { FOLIOFEN_NO_UPDATE_CHECK: '1' } }), true);
  assert.equal(isUpdateCheckDisabled({ env: { FOLIOFEN_NO_UPDATE_CHECK: 'true' } }), true);
  assert.equal(isUpdateCheckDisabled({ env: { FOLIOFEN_NO_UPDATE_CHECK: '0' } }), false);
  assert.equal(isUpdateCheckDisabled({ env: { NO_UPDATE_NOTIFIER: 'yes' } }), true);
  assert.equal(isUpdateCheckDisabled({ env: { CI: 'true' } }), true);
  assert.equal(isUpdateCheckDisabled({ env: { NODE_TEST_CONTEXT: 'child-v8' } }), true);
  assert.equal(isUpdateCheckDisabled({ env: { NODE_TEST_CONTEXT: 'child-v8' }, allowInTests: true }), false);
  assert.equal(
    isUpdateCheckDisabled({ env: { NODE_TEST_CONTEXT: 'child-v8', FOLIOFEN_NO_UPDATE_CHECK: '1' }, allowInTests: true }),
    true,
  );
});

test('detectInstallKind and formatUpgradeCommand match npx, git, pnpm, yarn, and global npm installs', () => {
  const npxRoot = '/Users/demo/.npm/_npx/abc123/node_modules/@lifan-builds/foliofen-cli';
  assert.equal(detectInstallKind({ packageRoot: npxRoot, env: {}, pathExists: () => false }), 'npx');
  assert.equal(formatUpgradeCommand({ packageRoot: npxRoot, env: {}, pathExists: () => false }), `npx --yes ${PACKAGE_NAME}@latest`);

  assert.equal(
    detectInstallKind({ packageRoot: '/tmp/any-dir', env: { npm_command: 'exec' }, pathExists: () => false }),
    'npx',
  );

  const gitRoot = '/Users/demo/Project/foliofen-cli';
  assert.equal(
    detectInstallKind({ packageRoot: gitRoot, env: {}, pathExists: (p) => p === path.join(gitRoot, '.git') }),
    'git',
  );
  assert.equal(
    formatUpgradeCommand({ packageRoot: gitRoot, env: {}, pathExists: (p) => p === path.join(gitRoot, '.git') }),
    'git pull --ff-only && npm ci',
  );

  const pnpmRoot = '/Users/demo/Library/pnpm/global/5/node_modules/@lifan-builds/foliofen-cli';
  assert.equal(detectInstallKind({ packageRoot: pnpmRoot, env: {}, pathExists: () => false }), 'pnpm');
  assert.equal(formatUpgradeCommand({ packageRoot: pnpmRoot, env: {}, pathExists: () => false }), `pnpm add -g ${PACKAGE_NAME}@latest`);

  const yarnRoot = '/Users/demo/.config/yarn/global/node_modules/@lifan-builds/foliofen-cli';
  assert.equal(detectInstallKind({ packageRoot: yarnRoot, env: {}, pathExists: () => false }), 'yarn');
  assert.equal(formatUpgradeCommand({ packageRoot: yarnRoot, env: {}, pathExists: () => false }), `yarn global add ${PACKAGE_NAME}@latest`);

  const npmRoot = '/opt/homebrew/lib/node_modules/@lifan-builds/foliofen-cli';
  assert.equal(detectInstallKind({ packageRoot: npmRoot, env: {}, pathExists: () => false }), 'npm');
  assert.equal(formatUpgradeCommand({ packageRoot: npmRoot, env: {}, pathExists: () => false }), `npm install -g ${PACKAGE_NAME}@latest`);
});

test('candidateVersionUrls uses npm registry with GitHub fallback and honors FOLIOFEN_VERSION_CHECK_URL', () => {
  const defaults = candidateVersionUrls({ env: {} });
  assert.equal(defaults[0], `https://registry.npmjs.org/${PACKAGE_NAME}/latest`);
  assert.equal(defaults.at(-1), GITHUB_PACKAGE_JSON_URL);

  const overridden = candidateVersionUrls({
    env: { FOLIOFEN_VERSION_CHECK_URL: 'http://127.0.0.1:9999/version.json' },
  });
  assert.deepEqual(overridden, ['http://127.0.0.1:9999/version.json']);
});

test('parseRemoteVersionPayload extracts version from npm registry and package.json payloads', () => {
  assert.deepEqual(parseRemoteVersionPayload('{"name":"@lifan-builds/foliofen-cli","version":"0.2.0"}'), {
    latest_version: '0.2.0',
  });
  assert.deepEqual(parseRemoteVersionPayload('{"latest_version":"0.2.1"}'), {
    latest_version: '0.2.1',
  });
  assert.equal(parseRemoteVersionPayload(''), null);
  assert.equal(parseRemoteVersionPayload('not json'), null);
  assert.equal(parseRemoteVersionPayload('{"version":""}'), null);
  assert.equal(parseRemoteVersionPayload('[]'), null);
});

test('getUpdateStatus caches for 12h atomically, falls back to GitHub, and refreshes after TTL', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'foliofen-update-cache-'));
  const cachePath = path.join(tempDir, 'cache', 'update-check.json');
  const seenUrls = [];
  let nowSec = 1_700_000_000;

  const fetchImpl = async (url, init) => {
    seenUrls.push(url);
    assert.ok(init?.signal instanceof AbortSignal, 'fetch should receive an AbortSignal timeout');
    if (url.includes('registry.npmjs.org')) {
      return mockResponse('error', { status: 503 });
    }
    if (url === GITHUB_PACKAGE_JSON_URL) {
      return mockResponse({ name: PACKAGE_NAME, version: '0.2.0' });
    }
    return mockResponse('not found', { status: 404 });
  };

  const first = await getUpdateStatus({
    packageRoot: '/opt/homebrew/lib/node_modules/@lifan-builds/foliofen-cli',
    currentVersion: '0.1.2',
    cachePath,
    env: {},
    allowInTests: true,
    fetchImpl,
    nowFn: () => nowSec,
    pathExists: () => false,
  });

  assert.equal(first.latest_version, '0.2.0');
  assert.equal(first.update_available, true);
  assert.equal(first.should_notify, true);
  assert.equal(first.install_kind, 'npm');
  assert.equal(first.upgrade_command, `npm install -g ${PACKAGE_NAME}@latest`);
  assert.equal(seenUrls.at(-1), GITHUB_PACKAGE_JSON_URL);

  // Verify atomic write leaves only update-check.json in cache directory.
  const files = await readdir(path.dirname(cachePath));
  assert.deepEqual(files, ['update-check.json']);

  // Within 12h TTL: zero new network calls.
  const countAfterFirst = seenUrls.length;
  nowSec += UPDATE_CHECK_TTL_SECONDS - 60;
  const cached = await getUpdateStatus({
    packageRoot: '/opt/homebrew/lib/node_modules/@lifan-builds/foliofen-cli',
    currentVersion: '0.1.2',
    cachePath,
    env: {},
    allowInTests: true,
    fetchImpl,
    nowFn: () => nowSec,
    pathExists: () => false,
  });
  assert.equal(seenUrls.length, countAfterFirst);
  assert.equal(cached.latest_version, '0.2.0');

  // After 12h TTL: refreshes from network again.
  nowSec += 120;
  await getUpdateStatus({
    packageRoot: '/opt/homebrew/lib/node_modules/@lifan-builds/foliofen-cli',
    currentVersion: '0.1.2',
    cachePath,
    env: {},
    allowInTests: true,
    fetchImpl,
    nowFn: () => nowSec,
    pathExists: () => false,
  });
  assert.ok(seenUrls.length > countAfterFirst);
});

test('getUpdateStatus applies 30m failure backoff and respects forceRefresh', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'foliofen-update-backoff-'));
  const cachePath = path.join(tempDir, 'update-check.json');
  let nowSec = 1_700_000_000;
  let calls = 0;

  const failingFetch = async () => {
    calls += 1;
    throw new Error('network down');
  };

  const first = await getUpdateStatus({
    currentVersion: '0.1.2',
    cachePath,
    env: { FOLIOFEN_VERSION_CHECK_URL: 'http://127.0.0.1:1/fail' },
    allowInTests: true,
    fetchImpl: failingFetch,
    nowFn: () => nowSec,
  });
  assert.equal(first.latest_version, null);
  assert.equal(first.update_available, false);
  assert.equal(calls, 1);

  // Within 30m backoff window: skips network call.
  nowSec += UPDATE_FAILURE_BACKOFF_SECONDS - 10;
  await getUpdateStatus({
    currentVersion: '0.1.2',
    cachePath,
    env: { FOLIOFEN_VERSION_CHECK_URL: 'http://127.0.0.1:1/fail' },
    allowInTests: true,
    fetchImpl: failingFetch,
    nowFn: () => nowSec,
  });
  assert.equal(calls, 1);

  // forceRefresh bypasses backoff.
  await getUpdateStatus({
    currentVersion: '0.1.2',
    cachePath,
    env: { FOLIOFEN_VERSION_CHECK_URL: 'http://127.0.0.1:1/fail' },
    forceRefresh: true,
    fetchImpl: failingFetch,
    nowFn: () => nowSec,
  });
  assert.equal(calls, 2);

  // After 30m backoff expires: retries automatically.
  nowSec += UPDATE_FAILURE_BACKOFF_SECONDS + 1;
  await getUpdateStatus({
    currentVersion: '0.1.2',
    cachePath,
    env: { FOLIOFEN_VERSION_CHECK_URL: 'http://127.0.0.1:1/fail' },
    allowInTests: true,
    fetchImpl: failingFetch,
    nowFn: () => nowSec,
  });
  assert.equal(calls, 3);
});

test('markUpdateNotified snoozes the same version for 24h and alerts immediately on newer versions', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'foliofen-update-snooze-'));
  const cachePath = path.join(tempDir, 'update-check.json');
  let nowSec = 1_700_000_000;

  writeUpdateCacheFile(cachePath, {
    checked_ts: nowSec,
    checked_at: '2026-12-01T00:00:00Z',
    latest_version: '0.2.0',
  });

  const before = await getUpdateStatus({
    currentVersion: '0.1.2',
    cachePath,
    cachedOnly: true,
    nowFn: () => nowSec,
  });
  assert.equal(before.should_notify, true);

  markUpdateNotified('0.2.0', { cachePath, nowFn: () => nowSec });

  // 1 hour later: same version is snoozed.
  nowSec += 3600;
  const snoozed = await getUpdateStatus({
    currentVersion: '0.1.2',
    cachePath,
    cachedOnly: true,
    nowFn: () => nowSec,
  });
  assert.equal(snoozed.update_available, true);
  assert.equal(snoozed.should_notify, false);

  // New version 0.3.0 arrives before 24h: immediately notifies.
  writeUpdateCacheFile(cachePath, {
    ...readUpdateCacheFile(cachePath),
    latest_version: '0.3.0',
  });
  const newer = await getUpdateStatus({
    currentVersion: '0.1.2',
    cachePath,
    cachedOnly: true,
    nowFn: () => nowSec,
  });
  assert.equal(newer.should_notify, true);

  // Re-test 24h expiry for 0.2.0.
  writeUpdateCacheFile(cachePath, {
    ...readUpdateCacheFile(cachePath),
    latest_version: '0.2.0',
  });
  nowSec += UPDATE_NOTIFY_SNOOZE_SECONDS;
  const expired = await getUpdateStatus({
    currentVersion: '0.1.2',
    cachePath,
    cachedOnly: true,
    nowFn: () => nowSec,
  });
  assert.equal(expired.should_notify, true);
});

test('getUpdateStatus works against a local HTTP server via FOLIOFEN_VERSION_CHECK_URL and honors timeout', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'foliofen-update-http-'));
  const cachePath = path.join(tempDir, 'update-check.json');

  await withLocalServer((req, res) => {
    if (req.url === '/slow') {
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ version: '9.9.9' }));
        }
      }, 250);
      timer.unref?.();
      req.on('close', () => clearTimeout(timer));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: '0.4.0' }));
  }, async (baseUrl) => {
    const timedOut = await getUpdateStatus({
      currentVersion: '0.1.2',
      cachePath,
      env: { FOLIOFEN_VERSION_CHECK_URL: `${baseUrl}/slow` },
      forceRefresh: true,
      timeoutMs: 40,
    });
    assert.equal(timedOut.latest_version, null);

    const fresh = await getUpdateStatus({
      currentVersion: '0.1.2',
      cachePath,
      env: { FOLIOFEN_VERSION_CHECK_URL: `${baseUrl}/latest` },
      forceRefresh: true,
      timeoutMs: 1500,
    });
    assert.equal(fresh.latest_version, '0.4.0');
    assert.equal(fresh.update_available, true);
  });
});

test('runUpdate supports checkOnly, git checkout, global npm/pnpm/yarn, and ephemeral npx installs', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'foliofen-run-update-'));
  const cachePath = path.join(tempDir, 'update-check.json');

  // checkOnly mode
  const checkRes = await runUpdate({
    checkOnly: true,
    currentVersion: '0.1.2',
    cachePath,
    env: { FOLIOFEN_VERSION_CHECK_URL: 'http://example.test/latest' },
    fetchImpl: async () => mockResponse({ version: '0.2.5' }),
    packageRoot: '/opt/homebrew/lib/node_modules/@lifan-builds/foliofen-cli',
    pathExists: () => false,
  });
  assert.equal(checkRes.ok, true);
  assert.equal(checkRes.mode, 'check');
  assert.equal(checkRes.update_available, true);
  assert.equal(checkRes.latest_version, '0.2.5');
  assert.equal(existsSync(cachePath), true);

  // git checkout update runs git pull --ff-only then npm ci and clears cache
  const gitCalls = [];
  const gitRoot = '/Users/demo/Project/foliofen-cli';
  const gitRes = await runUpdate({
    packageRoot: gitRoot,
    currentVersion: '0.1.2',
    cachePath,
    env: {},
    pathExists: (p) => p === path.join(gitRoot, '.git'),
    readVersion: () => '0.2.5',
    runCommand: async (bin, args, opts) => {
      gitCalls.push({ bin, args, envFlag: opts.env.FOLIOFEN_NO_UPDATE_CHECK });
      return { ok: true, exitCode: 0, stdout: 'ok', stderr: '' };
    },
  });
  assert.equal(gitRes.ok, true);
  assert.equal(gitRes.updated, true);
  assert.equal(gitRes.install_kind, 'git');
  assert.equal(gitRes.new_version, '0.2.5');
  assert.deepEqual(gitCalls, [
    { bin: 'git', args: ['pull', '--ff-only'], envFlag: '1' },
    { bin: 'npm', args: ['ci'], envFlag: '1' },
  ]);
  assert.equal(existsSync(cachePath), false);

  // git pull failure stops before npm ci
  const failedGitCalls = [];
  const failedGit = await runUpdate({
    packageRoot: gitRoot,
    currentVersion: '0.1.2',
    cachePath,
    env: {},
    pathExists: (p) => p === path.join(gitRoot, '.git'),
    runCommand: async (bin, args) => {
      failedGitCalls.push([bin, args]);
      return { ok: false, exitCode: 1, stdout: '', stderr: 'dirty tree' };
    },
  });
  assert.equal(failedGit.ok, false);
  assert.equal(failedGitCalls.length, 1);
  assert.match(failedGit.error, /git pull --ff-only failed/);

  // global npm install
  writeUpdateCacheFile(cachePath, { checked_ts: 1, latest_version: '0.2.5' });
  const npmCalls = [];
  const npmRes = await runUpdate({
    packageRoot: '/opt/homebrew/lib/node_modules/@lifan-builds/foliofen-cli',
    currentVersion: '0.1.2',
    cachePath,
    env: {},
    pathExists: () => false,
    runCommand: async (bin, args) => {
      npmCalls.push([bin, args]);
      return { ok: true, exitCode: 0, stdout: 'installed', stderr: '' };
    },
  });
  assert.equal(npmRes.ok, true);
  assert.equal(npmRes.updated, true);
  assert.equal(npmRes.install_kind, 'npm');
  assert.deepEqual(npmCalls, [['npm', ['install', '-g', `${PACKAGE_NAME}@latest`]]]);
  assert.equal(existsSync(cachePath), false);

  // ephemeral npx install returns upgrade command cleanly without spawning subprocess
  writeUpdateCacheFile(cachePath, { checked_ts: 1, latest_version: '0.2.5' });
  let npxCommandRan = false;
  const npxRes = await runUpdate({
    packageRoot: '/Users/demo/.npm/_npx/1234/node_modules/@lifan-builds/foliofen-cli',
    currentVersion: '0.1.2',
    cachePath,
    env: {},
    pathExists: () => false,
    runCommand: async () => {
      npxCommandRan = true;
      return { ok: true, exitCode: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(npxRes.ok, true);
  assert.equal(npxRes.updated, false);
  assert.equal(npxRes.action_required, true);
  assert.equal(npxRes.install_kind, 'npx');
  assert.equal(npxRes.upgrade_command, `npx --yes ${PACKAGE_NAME}@latest`);
  assert.equal(npxCommandRan, false);
  assert.equal(existsSync(cachePath), false);

  clearUpdateCheckCache({ cachePath });
});

test('maybePrintUpdateNotice writes only to TTY stderr, skips JSON mode, and snoozes after notifying', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'foliofen-notice-'));
  const cachePath = path.join(tempDir, 'update-check.json');
  const nowSec = 1_700_000_000;

  writeUpdateCacheFile(cachePath, {
    checked_ts: nowSec,
    checked_at: '2026-12-01T00:00:00Z',
    latest_version: '0.9.0',
  });

  let nonTtyOut = '';
  const printedNonTty = await maybePrintUpdateNotice({
    stderr: { isTTY: false, write: (chunk) => { nonTtyOut += chunk; } },
    currentVersion: '0.1.2',
    cachePath,
    nowFn: () => nowSec,
  });
  assert.equal(printedNonTty, false);
  assert.equal(nonTtyOut, '');

  let jsonOut = '';
  const printedJson = await maybePrintUpdateNotice({
    stderr: { isTTY: true, write: (chunk) => { jsonOut += chunk; } },
    jsonOutput: true,
    currentVersion: '0.1.2',
    cachePath,
    nowFn: () => nowSec,
  });
  assert.equal(printedJson, false);
  assert.equal(jsonOut, '');

  let ttyOut = '';
  const printedFirst = await maybePrintUpdateNotice({
    stderr: { isTTY: true, write: (chunk) => { ttyOut += chunk; } },
    currentVersion: '0.1.2',
    cachePath,
    nowFn: () => nowSec,
  });
  assert.equal(printedFirst, true);
  assert.match(ttyOut, /Update available: foliofen-cli v0\.1\.2 -> v0\.9\.0/);

  // Second call within 24h is snoozed via markUpdateNotified.
  let secondOut = '';
  const printedSecond = await maybePrintUpdateNotice({
    stderr: { isTTY: true, write: (chunk) => { secondOut += chunk; } },
    currentVersion: '0.1.2',
    cachePath,
    nowFn: () => nowSec + 60,
  });
  assert.equal(printedSecond, false);
  assert.equal(secondOut, '');
});

test('CLI update --check --json and --help work cleanly without live network', async () => {
  const tempHome = await mkdtemp(path.join(tmpdir(), 'foliofen-cli-update-home-'));
  await withLocalServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: '9.9.9' }));
  }, async (baseUrl) => {
    const env = {
      ...process.env,
      HOME: tempHome,
      FOLIOFEN_VERSION_CHECK_URL: `${baseUrl}/latest`,
    };
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['src/cli.mjs', 'update', '--check', '--json'],
      { cwd: REPO_ROOT, env },
    );
    assert.equal(stderr, '');
    const payload = JSON.parse(stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.mode, 'check');
    assert.equal(payload.latest_version, '9.9.9');
    assert.equal(payload.update_available, true);
    assert.equal(payload.install_kind, 'git');
    assert.equal(payload.upgrade_command, 'git pull --ff-only && npm ci');

    const human = await execFileAsync(
      process.execPath,
      ['src/cli.mjs', 'update', '--check'],
      { cwd: REPO_ROOT, env },
    );
    assert.equal(human.stderr, '');
    assert.match(human.stdout, /Update available: foliofen-cli v\S+ -> v9\.9\.9/);
    assert.match(human.stdout, /Upgrade: git pull --ff-only && npm ci/);
  });

  // Verify usage includes update subcommand and JSON commands never get polluted.
  let helpOut = '';
  const origWrite = process.stdout.write;
  process.stdout.write = (chunk) => {
    helpOut += chunk;
    return true;
  };
  try {
    await main(['--help']);
  } finally {
    process.stdout.write = origWrite;
  }
  assert.match(helpOut, /foliofen-cli update \[--check\] \[--json\]/);
});

test('CLI records list --json never emits update notices even when stderr is a TTY', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'foliofen-cli-json-silent-'));
  const storePath = path.join(dir, 'store.json');
  await writeFile(storePath, JSON.stringify({
    version: 1,
    records: [],
    indexCards: [],
  }), 'utf8');

  const prevTTY = process.stderr.isTTY;
  const origLog = console.log;
  const origStderrWrite = process.stderr.write;
  let stdoutText = '';
  let stderrText = '';
  Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true });
  console.log = (chunk) => { stdoutText += `${chunk}\n`; };
  process.stderr.write = (chunk) => {
    stderrText += chunk;
    return true;
  };
  try {
    await main(['records', 'list', '--json', '--store', storePath]);
  } finally {
    Object.defineProperty(process.stderr, 'isTTY', { value: prevTTY, configurable: true });
    console.log = origLog;
    process.stderr.write = origStderrWrite;
  }

  assert.deepEqual(JSON.parse(stdoutText), []);
  assert.equal(stderrText, '');
});
