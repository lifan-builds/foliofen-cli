// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readPackageMetadata(packageRoot = PACKAGE_ROOT) {
  try {
    const raw = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
    return {
      name: typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : '@lifan-builds/foliofen-cli',
      version: typeof raw?.version === 'string' && raw.version.trim() ? raw.version.trim() : '0.0.0',
    };
  } catch {
    return { name: '@lifan-builds/foliofen-cli', version: '0.0.0' };
  }
}

const PACKAGE_META = readPackageMetadata(PACKAGE_ROOT);

export const PACKAGE_NAME = PACKAGE_META.name;
export const CURRENT_VERSION = PACKAGE_META.version;
export const GITHUB_PACKAGE_JSON_URL = 'https://raw.githubusercontent.com/lifan-builds/foliofen-cli/main/package.json';

export const UPDATE_CHECK_TTL_SECONDS = 43200; // 12 hours
export const UPDATE_FAILURE_BACKOFF_SECONDS = 1800; // 30 minutes
export const UPDATE_NOTIFY_SNOOZE_SECONDS = 86400; // 24 hours
export const UPDATE_CHECK_TIMEOUT_MS = 1500;

export function parseVersionTuple(raw) {
  if (!raw || typeof raw !== 'string') return [0, 0, 0];
  const core = raw.trim().replace(/^v/i, '').split('-', 1)[0];
  const nums = (core.match(/\d+/g) || []).map((part) => Number.parseInt(part, 10));
  while (nums.length < 3) nums.push(0);
  return nums;
}

export function compareVersions(left, right) {
  const leftTuple = parseVersionTuple(left);
  const rightTuple = parseVersionTuple(right);
  const length = Math.max(leftTuple.length, rightTuple.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftTuple[index] || 0;
    const b = rightTuple[index] || 0;
    if (a !== b) return a > b ? 1 : -1;
  }
  const leftPre = typeof left === 'string' && left.includes('-') ? left.split('-').slice(1).join('-') : '';
  const rightPre = typeof right === 'string' && right.includes('-') ? right.split('-').slice(1).join('-') : '';
  if (!leftPre && rightPre) return 1;
  if (leftPre && !rightPre) return -1;
  if (leftPre !== rightPre) return leftPre > rightPre ? 1 : -1;
  return 0;
}

export function getUpdateCheckCachePath({ homeDir = os.homedir() } = {}) {
  return path.join(homeDir, '.cache', 'foliofen-cli', 'update-check.json');
}

function isTruthyEnv(env, name) {
  return ['1', 'true', 'yes'].includes(String(env?.[name] || '').trim().toLowerCase());
}

export function isUpdateCheckDisabled({ env = process.env, allowInTests = false } = {}) {
  if (
    isTruthyEnv(env, 'FOLIOFEN_NO_UPDATE_CHECK')
    || isTruthyEnv(env, 'NO_UPDATE_NOTIFIER')
    || isTruthyEnv(env, 'CI')
  ) {
    return true;
  }
  return !allowInTests && Boolean(String(env?.NODE_TEST_CONTEXT || '').trim());
}

export function detectInstallKind({
  packageRoot = PACKAGE_ROOT,
  env = process.env,
  pathExists = existsSync,
} = {}) {
  const root = path.resolve(packageRoot);
  const normalized = root.replace(/\\/g, '/');

  if (/(?:^|\/)(?:_npx|pnpm-dlx|dlx)\//.test(normalized) || String(env?.npm_command || '').trim() === 'exec') {
    return 'npx';
  }
  if (pathExists(path.join(root, '.git'))) {
    return 'git';
  }
  const userAgent = String(env?.npm_config_user_agent || '');
  if (
    /(?:^|\/)(?:\.local\/share\/pnpm|Library\/pnpm|pnpm\/global|pnpm-global|\.pnpm)\//.test(normalized)
    || (normalized.includes('/node_modules/') && /^pnpm\//i.test(userAgent))
  ) {
    return 'pnpm';
  }
  if (
    /(?:^|\/)(?:\.config\/yarn\/global|yarn\/global|\.yarn)\//.test(normalized)
    || (normalized.includes('/node_modules/') && /^yarn\//i.test(userAgent))
  ) {
    return 'yarn';
  }
  return 'npm';
}

export function formatUpgradeCommand({
  packageRoot = PACKAGE_ROOT,
  installKind,
  packageName = PACKAGE_NAME,
  env = process.env,
  pathExists = existsSync,
} = {}) {
  const kind = installKind || detectInstallKind({ packageRoot, env, pathExists });
  if (kind === 'git') return 'git pull --ff-only && npm ci';
  if (kind === 'npx') return `npx --yes ${packageName}@latest`;
  if (kind === 'pnpm') return `pnpm add -g ${packageName}@latest`;
  if (kind === 'yarn') return `yarn global add ${packageName}@latest`;
  return `npm install -g ${packageName}@latest`;
}

export function candidateVersionUrls({ env = process.env, packageName = PACKAGE_NAME } = {}) {
  const override = String(env?.FOLIOFEN_VERSION_CHECK_URL || '').trim();
  if (override) return [override];
  const urls = [`https://registry.npmjs.org/${packageName}/latest`];
  if (packageName !== 'foliofen-cli') {
    urls.push('https://registry.npmjs.org/foliofen-cli/latest');
  }
  urls.push(GITHUB_PACKAGE_JSON_URL);
  return urls;
}

export function parseRemoteVersionPayload(text) {
  if (typeof text !== 'string') return null;
  const stripped = text.trim();
  if (!stripped || !stripped.startsWith('{')) return null;
  let parsed;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const version = String(parsed.version || parsed.latest_version || '').trim();
  if (!version || !/\d/.test(version)) return null;
  return { latest_version: version };
}

export function readUpdateCacheFile(cachePath) {
  if (!cachePath) return {};
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeUpdateCacheFile(cachePath, data) {
  if (!cachePath) return;
  const dir = path.dirname(cachePath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(cachePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, cachePath);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}

function buildUpdateStatusFromCache(cacheData, {
  packageRoot = PACKAGE_ROOT,
  currentVersion = CURRENT_VERSION,
  packageName = PACKAGE_NAME,
  env = process.env,
  pathExists = existsSync,
  nowTs,
}) {
  const installKind = detectInstallKind({ packageRoot, env, pathExists });
  const upgradeCommand = formatUpgradeCommand({ packageRoot, installKind, packageName, env, pathExists });
  const latestVersion = String(cacheData?.latest_version || '').trim() || null;
  const checkedAt = String(cacheData?.checked_at || '').trim() || null;
  const updateAvailable = Boolean(latestVersion && compareVersions(latestVersion, currentVersion) > 0);

  const lastNotifiedVersion = String(cacheData?.last_notified_version || '').trim();
  const lastNotifiedTs = Number(cacheData?.last_notified_ts || 0);
  const shouldNotify = Boolean(
    updateAvailable
    && latestVersion
    && (lastNotifiedVersion !== latestVersion || (nowTs - lastNotifiedTs) >= UPDATE_NOTIFY_SNOOZE_SECONDS),
  );

  return {
    current_version: currentVersion,
    latest_version: latestVersion,
    checked_at: checkedAt,
    update_available: updateAvailable,
    should_notify: shouldNotify,
    install_kind: installKind,
    upgrade_command: upgradeCommand,
  };
}

function createRequestSignal(timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) {
    return { signal: timeoutSignal, cleanup: () => {} };
  }
  const controller = new AbortController();
  const onAbort = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  if (externalSignal.aborted || timeoutSignal.aborted) {
    controller.abort();
    return { signal: controller.signal, cleanup: () => {} };
  }
  externalSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSignal.addEventListener('abort', onAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      externalSignal.removeEventListener('abort', onAbort);
      timeoutSignal.removeEventListener('abort', onAbort);
    },
  };
}

export async function getUpdateStatus({
  packageRoot = PACKAGE_ROOT,
  currentVersion = CURRENT_VERSION,
  packageName = PACKAGE_NAME,
  cachePath,
  homeDir = os.homedir(),
  cachedOnly = false,
  forceRefresh = false,
  allowInTests = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  nowFn = () => Date.now() / 1000,
  timeoutMs = UPDATE_CHECK_TIMEOUT_MS,
  signal,
  pathExists = existsSync,
} = {}) {
  const nowTs = nowFn();
  const resolvedCachePath = cachePath || getUpdateCheckCachePath({ homeDir });
  const cached = readUpdateCacheFile(resolvedCachePath);

  const checkedTs = Number(cached.checked_ts || 0);
  const failedTs = Number(cached.failed_ts || 0);
  const cacheFresh = checkedTs > 0 && (nowTs - checkedTs) < UPDATE_CHECK_TTL_SECONDS;
  const inBackoff = failedTs > 0 && (nowTs - failedTs) < UPDATE_FAILURE_BACKOFF_SECONDS;

  if (
    !forceRefresh
    && (
      cachedOnly
      || isUpdateCheckDisabled({ env, allowInTests })
      || cacheFresh
      || inBackoff
    )
  ) {
    return buildUpdateStatusFromCache(cached, {
      packageRoot,
      currentVersion,
      packageName,
      env,
      pathExists,
      nowTs,
    });
  }

  let fetched = null;
  for (const url of candidateVersionUrls({ env, packageName })) {
    if (signal?.aborted) break;
    const { signal: reqSignal, cleanup } = createRequestSignal(timeoutMs, signal);
    try {
      const response = await fetchImpl(url, {
        headers: {
          'User-Agent': `foliofen-cli/${currentVersion}`,
          Accept: 'application/json',
        },
        signal: reqSignal,
      });
      if (!response || !response.ok) continue;
      const parsed = parseRemoteVersionPayload(await response.text());
      if (parsed) {
        fetched = parsed;
        break;
      }
    } catch {
      // Fall through to next candidate URL.
    } finally {
      cleanup();
    }
  }

  if (fetched) {
    const checkedAt = new Date(Math.round(nowTs * 1000)).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const updatedCache = {
      ...cached,
      checked_ts: nowTs,
      checked_at: checkedAt,
      failed_ts: 0,
      latest_version: fetched.latest_version,
    };
    writeUpdateCacheFile(resolvedCachePath, updatedCache);
    return buildUpdateStatusFromCache(updatedCache, {
      packageRoot,
      currentVersion,
      packageName,
      env,
      pathExists,
      nowTs,
    });
  }

  if (!signal?.aborted) {
    writeUpdateCacheFile(resolvedCachePath, { ...cached, failed_ts: nowTs });
  }
  return buildUpdateStatusFromCache(cached, {
    packageRoot,
    currentVersion,
    packageName,
    env,
    pathExists,
    nowTs,
  });
}

export function markUpdateNotified(
  latestVersion,
  {
    cachePath,
    homeDir = os.homedir(),
    nowFn = () => Date.now() / 1000,
  } = {},
) {
  if (!latestVersion) return;
  const resolvedCachePath = cachePath || getUpdateCheckCachePath({ homeDir });
  const cached = readUpdateCacheFile(resolvedCachePath);
  cached.last_notified_version = latestVersion;
  cached.last_notified_ts = nowFn();
  writeUpdateCacheFile(resolvedCachePath, cached);
}

export function clearUpdateCheckCache({ cachePath, homeDir = os.homedir() } = {}) {
  const resolvedCachePath = cachePath || getUpdateCheckCachePath({ homeDir });
  try {
    rmSync(resolvedCachePath, { force: true });
  } catch {
    // Ignore missing/unremovable cache file.
  }
}

async function defaultRunCommand(command, args, { cwd, env } = {}) {
  const executable = process.platform === 'win32' && ['npm', 'pnpm', 'yarn'].includes(command)
    ? `${command}.cmd`
    : command;
  try {
    const { stdout = '', stderr = '' } = await execFileAsync(executable, args, {
      cwd,
      env,
      timeout: 300000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return {
      ok: true,
      exitCode: 0,
      stdout: String(stdout).trim().slice(-400),
      stderr: String(stderr).trim().slice(-400),
    };
  } catch (error) {
    return {
      ok: false,
      exitCode: typeof error?.code === 'number' ? error.code : 1,
      stdout: String(error?.stdout || '').trim().slice(-400),
      stderr: String(error?.stderr || error?.message || '').trim().slice(-400),
    };
  }
}

export async function runUpdate({
  checkOnly = false,
  packageRoot = PACKAGE_ROOT,
  currentVersion = CURRENT_VERSION,
  packageName = PACKAGE_NAME,
  cachePath,
  homeDir = os.homedir(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  runCommand = defaultRunCommand,
  nowFn = () => Date.now() / 1000,
  timeoutMs = UPDATE_CHECK_TIMEOUT_MS,
  pathExists = existsSync,
  readVersion = (root) => readPackageMetadata(root).version,
} = {}) {
  const resolvedCachePath = cachePath || getUpdateCheckCachePath({ homeDir });
  if (checkOnly) {
    const status = await getUpdateStatus({
      packageRoot,
      currentVersion,
      packageName,
      cachePath: resolvedCachePath,
      forceRefresh: true,
      allowInTests: true,
      env,
      fetchImpl,
      nowFn,
      timeoutMs,
      pathExists,
    });
    const ok = status.latest_version !== null;
    return {
      ok,
      mode: 'check',
      ...status,
      steps: [],
      ...(ok ? {} : { error: 'Could not reach npm registry or GitHub to check for updates.' }),
    };
  }

  const installKind = detectInstallKind({ packageRoot, env, pathExists });
  const upgradeCommand = formatUpgradeCommand({ packageRoot, installKind, packageName, env, pathExists });

  if (installKind === 'npx') {
    clearUpdateCheckCache({ cachePath: resolvedCachePath });
    return {
      ok: true,
      mode: 'update',
      updated: false,
      action_required: true,
      install_kind: installKind,
      current_version: currentVersion,
      upgrade_command: upgradeCommand,
      message: `Ephemeral npx install detected; run \`${upgradeCommand}\` directly to use the latest release.`,
      steps: [],
    };
  }

  const childEnv = { ...env, FOLIOFEN_NO_UPDATE_CHECK: '1' };
  const steps = [];

  if (installKind === 'git') {
    const pullResult = await runCommand('git', ['pull', '--ff-only'], { cwd: packageRoot, env: childEnv });
    steps.push({ step: 'git_pull', command: 'git pull --ff-only', ...pullResult });
    if (!pullResult.ok) {
      return {
        ok: false,
        mode: 'update',
        updated: false,
        install_kind: installKind,
        current_version: currentVersion,
        upgrade_command: upgradeCommand,
        steps,
        error: 'git pull --ff-only failed; commit or stash local changes and retry.',
      };
    }

    const ciResult = await runCommand('npm', ['ci'], { cwd: packageRoot, env: childEnv });
    steps.push({ step: 'npm_ci', command: 'npm ci', ...ciResult });
    if (!ciResult.ok) {
      return {
        ok: false,
        mode: 'update',
        updated: false,
        install_kind: installKind,
        current_version: currentVersion,
        upgrade_command: upgradeCommand,
        steps,
        error: 'npm ci failed after git pull.',
      };
    }

    clearUpdateCheckCache({ cachePath: resolvedCachePath });
    const newVersion = readVersion(packageRoot) || currentVersion;
    return {
      ok: true,
      mode: 'update',
      updated: true,
      install_kind: installKind,
      current_version: currentVersion,
      new_version: newVersion,
      upgrade_command: upgradeCommand,
      steps,
    };
  }

  const commandSpec = installKind === 'pnpm'
    ? { bin: 'pnpm', args: ['add', '-g', `${packageName}@latest`] }
    : installKind === 'yarn'
      ? { bin: 'yarn', args: ['global', 'add', `${packageName}@latest`] }
      : { bin: 'npm', args: ['install', '-g', `${packageName}@latest`] };

  const installResult = await runCommand(commandSpec.bin, commandSpec.args, { cwd: packageRoot, env: childEnv });
  steps.push({ step: `${installKind}_install`, command: upgradeCommand, ...installResult });
  if (!installResult.ok) {
    return {
      ok: false,
      mode: 'update',
      updated: false,
      install_kind: installKind,
      current_version: currentVersion,
      upgrade_command: upgradeCommand,
      steps,
      error: `Upgrade command failed: ${upgradeCommand}`,
    };
  }

  clearUpdateCheckCache({ cachePath: resolvedCachePath });
  return {
    ok: true,
    mode: 'update',
    updated: true,
    install_kind: installKind,
    current_version: currentVersion,
    upgrade_command: upgradeCommand,
    steps,
  };
}
