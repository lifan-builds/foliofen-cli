// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { execFile, spawn } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const UPDATE_WORKER_SCRIPT_PATH = fileURLToPath(import.meta.url);
export const PACKAGE_ROOT = path.resolve(path.dirname(UPDATE_WORKER_SCRIPT_PATH), '..', '..');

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
export const AUTO_UPDATE_RETRY_COOLDOWN_SECONDS = 21600; // 6 hours
export const AUTO_UPDATE_LOCK_STALE_SECONDS = 900; // 15 minutes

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

export function getAutoUpdateLockPath({ cachePath, homeDir = os.homedir() } = {}) {
  const resolvedCachePath = cachePath || getUpdateCheckCachePath({ homeDir });
  return path.join(path.dirname(resolvedCachePath), 'auto-update.lock');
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

export function isAutoUpdateDisabled({ allowInTests = false, env = process.env } = {}) {
  if (isUpdateCheckDisabled({ allowInTests, env })) {
    return true;
  }
  return (
    isTruthyEnv(env, 'FOLIOFEN_NO_AUTO_UPDATE')
    || isTruthyEnv(env, 'DISABLE_AUTOUPDATER')
  );
}

export function isPathWritable(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  try {
    accessSync(targetPath, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveNpxCacheRoot(packageRoot = PACKAGE_ROOT, pathExists = existsSync) {
  if (!packageRoot || typeof packageRoot !== 'string') return null;
  let current = path.resolve(packageRoot);
  while (true) {
    const parent = path.dirname(current);
    if (parent === current) return null;
    if (path.basename(current) === 'node_modules') {
      const candidateRoot = parent;
      const candidateParent = path.dirname(candidateRoot);
      if (
        path.basename(candidateParent) === '_npx'
        && pathExists(path.join(candidateRoot, 'package.json'))
      ) {
        return candidateRoot;
      }
    }
    current = parent;
  }
}

function resolveGlobalNodeModulesDir(packageRoot = PACKAGE_ROOT) {
  let current = path.resolve(packageRoot);
  while (true) {
    const parent = path.dirname(current);
    if (parent === current) return path.dirname(path.resolve(packageRoot));
    if (path.basename(current) === 'node_modules') {
      return current;
    }
    current = parent;
  }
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
  if (
    /(?:^|\/)Cellar\//.test(normalized)
    || /(?:^|\/)(?:opt\/homebrew|usr\/local|home\/linuxbrew\/\.linuxbrew)\/opt\//.test(normalized)
  ) {
    return 'homebrew';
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

export function resolveAutoUpdatePlan({
  packageRoot = PACKAGE_ROOT,
  packageName = PACKAGE_NAME,
  env = process.env,
  pathExists = existsSync,
  isWritable = isPathWritable,
} = {}) {
  const installKind = detectInstallKind({ packageRoot, env, pathExists });
  if (installKind === 'git' || installKind === 'homebrew') {
    return { eligible: false, reason: 'unsupported_install_kind', installKind };
  }
  if (installKind === 'npx') {
    const npxRoot = resolveNpxCacheRoot(packageRoot, pathExists);
    if (!npxRoot) {
      return { eligible: false, reason: 'npx_root_not_found', installKind };
    }
    if (!isWritable(npxRoot)) {
      return { eligible: false, reason: 'not_writable', installKind, targetDir: npxRoot };
    }
    return {
      eligible: true,
      installKind,
      targetDir: npxRoot,
      cwd: npxRoot,
      bin: 'npm',
      args: ['install', '--no-audit', '--no-fund', '--prefix', npxRoot, `${packageName}@latest`],
    };
  }
  const resolvedRoot = path.resolve(packageRoot);
  const targetDir = resolveGlobalNodeModulesDir(resolvedRoot);
  const writable = Boolean(
    isWritable(targetDir) && (!pathExists(resolvedRoot) || isWritable(resolvedRoot)),
  );
  if (!writable) {
    return { eligible: false, reason: 'not_writable', installKind, targetDir };
  }
  const commandSpec = installKind === 'pnpm'
    ? { bin: 'pnpm', args: ['add', '-g', `${packageName}@latest`] }
    : installKind === 'yarn'
      ? { bin: 'yarn', args: ['global', 'add', `${packageName}@latest`] }
      : { bin: 'npm', args: ['install', '--no-audit', '--no-fund', '-g', `${packageName}@latest`] };
  return {
    eligible: true,
    installKind,
    targetDir,
    cwd: targetDir,
    ...commandSpec,
  };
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
  if (kind === 'homebrew') return 'brew upgrade foliofen-cli';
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
  allowInTests = false,
  env = process.env,
  pathExists = existsSync,
  isWritable = isPathWritable,
  nowTs,
}) {
  const installKind = detectInstallKind({ packageRoot, env, pathExists });
  const upgradeCommand = formatUpgradeCommand({ packageRoot, installKind, packageName, env, pathExists });
  const latestVersion = String(cacheData?.latest_version || '').trim() || null;
  const checkedAt = String(cacheData?.checked_at || '').trim() || null;
  const updateAvailable = Boolean(latestVersion && compareVersions(latestVersion, currentVersion) > 0);
  const rawAutoUpdatedTo = String(cacheData?.auto_updated_to || '').trim() || null;
  const autoUpdatedTo = rawAutoUpdatedTo && compareVersions(rawAutoUpdatedTo, currentVersion) > 0
    ? rawAutoUpdatedTo
    : null;
  const plan = resolveAutoUpdatePlan({ packageRoot, packageName, env, pathExists, isWritable });
  const autoUpdateEnabled = Boolean(!isAutoUpdateDisabled({ allowInTests, env }) && plan.eligible);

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
    auto_update_enabled: autoUpdateEnabled,
    auto_updated_to: autoUpdatedTo,
  };
}

export function readCachedUpdateStatus({
  packageRoot = PACKAGE_ROOT,
  currentVersion = CURRENT_VERSION,
  packageName = PACKAGE_NAME,
  cachePath,
  homeDir = os.homedir(),
  allowInTests = false,
  env = process.env,
  nowFn = () => Date.now() / 1000,
  pathExists = existsSync,
  isWritable = isPathWritable,
} = {}) {
  const nowTs = nowFn();
  const resolvedCachePath = cachePath || getUpdateCheckCachePath({ homeDir });
  const cached = readUpdateCacheFile(resolvedCachePath);
  return buildUpdateStatusFromCache(cached, {
    packageRoot,
    currentVersion,
    packageName,
    allowInTests,
    env,
    pathExists,
    isWritable,
    nowTs,
  });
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
  isWritable = isPathWritable,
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
      allowInTests,
      env,
      pathExists,
      isWritable,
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
      allowInTests,
      env,
      pathExists,
      isWritable,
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
    allowInTests,
    env,
    pathExists,
    isWritable,
    nowTs,
  });
}

function readLockTimestamp(lockPath) {
  try {
    const raw = JSON.parse(readFileSync(lockPath, 'utf8'));
    const parsedTs = Number(raw?.started_ts || 0);
    if (Number.isFinite(parsedTs) && parsedTs > 0) return parsedTs;
  } catch {
    // Fall back to mtime when lock content is empty or non-JSON.
  }
  try {
    return statSync(lockPath).mtimeMs / 1000;
  } catch {
    return 0;
  }
}

function isAutoUpdateLockActive(lockPath, { nowTs }) {
  if (!existsSync(lockPath)) return false;
  const lockTs = readLockTimestamp(lockPath);
  if (!lockTs) return false;
  return (nowTs - lockTs) < AUTO_UPDATE_LOCK_STALE_SECONDS;
}

export function releaseAutoUpdateLock(lockPath) {
  if (!lockPath) return;
  try {
    rmSync(lockPath, { force: true });
  } catch {
    // Ignore missing/unremovable lockfile.
  }
}

export function acquireAutoUpdateLock(lockPath, { nowFn = () => Date.now() / 1000 } = {}) {
  if (!lockPath) return { acquired: false, reason: 'lock_error' };
  const nowTs = nowFn();
  const payload = `${JSON.stringify({ pid: process.pid, started_ts: nowTs })}\n`;

  const tryCreate = () => {
    mkdirSync(path.dirname(lockPath), { recursive: true });
    const fd = openSync(lockPath, 'wx', 0o600);
    try {
      writeFileSync(fd, payload, 'utf8');
    } finally {
      closeSync(fd);
    }
  };

  try {
    tryCreate();
    return { acquired: true, recoveredStale: false, lockPath, release: () => releaseAutoUpdateLock(lockPath) };
  } catch (error) {
    if (error?.code !== 'EEXIST') {
      return { acquired: false, reason: 'lock_error' };
    }
  }

  const lockTs = readLockTimestamp(lockPath);
  if (lockTs > 0 && (nowTs - lockTs) < AUTO_UPDATE_LOCK_STALE_SECONDS) {
    return { acquired: false, reason: 'locked' };
  }

  releaseAutoUpdateLock(lockPath);
  try {
    tryCreate();
    return { acquired: true, recoveredStale: true, lockPath, release: () => releaseAutoUpdateLock(lockPath) };
  } catch (error) {
    return { acquired: false, reason: error?.code === 'EEXIST' ? 'locked' : 'lock_error' };
  }
}

export function maybeTriggerAutoUpdate({
  status,
  packageRoot = PACKAGE_ROOT,
  currentVersion = CURRENT_VERSION,
  packageName = PACKAGE_NAME,
  cachePath,
  homeDir = os.homedir(),
  allowInTests = false,
  env = process.env,
  nowFn = () => Date.now() / 1000,
  pathExists = existsSync,
  isWritable = isPathWritable,
  spawnImpl = spawn,
  workerScriptPath = UPDATE_WORKER_SCRIPT_PATH,
} = {}) {
  if (isAutoUpdateDisabled({ allowInTests, env })) {
    return { triggered: false, reason: 'disabled' };
  }

  const resolvedCachePath = cachePath || getUpdateCheckCachePath({ homeDir });
  const cached = readUpdateCacheFile(resolvedCachePath);
  const latestVersion = String(status?.latest_version || cached.latest_version || '').trim() || null;
  if (!latestVersion || compareVersions(latestVersion, currentVersion) <= 0) {
    return { triggered: false, reason: 'up_to_date' };
  }

  const autoUpdatedTo = String(cached.auto_updated_to || '').trim();
  if (autoUpdatedTo && compareVersions(autoUpdatedTo, latestVersion) >= 0) {
    return { triggered: false, reason: 'already_updated', auto_updated_to: autoUpdatedTo };
  }

  const nowTs = nowFn();
  const attemptedVersion = String(cached.auto_update_attempted_version || '').trim();
  const attemptedTs = Number(cached.auto_update_attempted_ts || 0);
  if (
    attemptedVersion === latestVersion
    && attemptedTs > 0
    && (nowTs - attemptedTs) < AUTO_UPDATE_RETRY_COOLDOWN_SECONDS
  ) {
    return { triggered: false, reason: 'cooldown', latest_version: latestVersion };
  }

  const plan = resolveAutoUpdatePlan({ packageRoot, packageName, env, pathExists, isWritable });
  if (!plan.eligible) {
    return { triggered: false, reason: plan.reason, install_kind: plan.installKind };
  }

  const lockPath = getAutoUpdateLockPath({ cachePath: resolvedCachePath });
  if (isAutoUpdateLockActive(lockPath, { nowTs })) {
    return { triggered: false, reason: 'locked', install_kind: plan.installKind };
  }

  const childEnv = {
    ...env,
    FOLIOFEN_NO_AUTO_UPDATE: '1',
    FOLIOFEN_NO_UPDATE_CHECK: '1',
    DISABLE_AUTOUPDATER: '1',
  };
  const workerArgs = [
    workerScriptPath,
    '--background-apply',
    '--target-version', latestVersion,
    '--package-root', path.resolve(packageRoot),
    '--cache-path', resolvedCachePath,
    '--package-name', packageName,
  ];

  let child;
  try {
    child = spawnImpl(process.execPath, workerArgs, {
      detached: true,
      stdio: 'ignore',
      env: childEnv,
      windowsHide: true,
    });
    child?.unref?.();
  } catch {
    return { triggered: false, reason: 'spawn_failed', install_kind: plan.installKind };
  }

  writeUpdateCacheFile(resolvedCachePath, {
    ...cached,
    auto_update_attempted_version: latestVersion,
    auto_update_attempted_ts: nowTs,
  });

  return {
    triggered: true,
    pid: child?.pid ?? null,
    latest_version: latestVersion,
    install_kind: plan.installKind,
  };
}

export async function runBackgroundAutoUpdate({
  targetVersion,
  packageRoot = PACKAGE_ROOT,
  currentVersion = CURRENT_VERSION,
  packageName = PACKAGE_NAME,
  cachePath,
  homeDir = os.homedir(),
  env = process.env,
  runCommand = defaultRunCommand,
  nowFn = () => Date.now() / 1000,
  pathExists = existsSync,
  isWritable = isPathWritable,
  readVersion = (root) => readPackageMetadata(root).version,
} = {}) {
  const resolvedCachePath = cachePath || getUpdateCheckCachePath({ homeDir });
  const initialCache = readUpdateCacheFile(resolvedCachePath);
  const latestVersion = String(targetVersion || initialCache.latest_version || '').trim();
  if (!latestVersion || compareVersions(latestVersion, currentVersion) <= 0) {
    return { ok: false, updated: false, reason: 'up_to_date' };
  }

  const plan = resolveAutoUpdatePlan({ packageRoot, packageName, env, pathExists, isWritable });
  if (!plan.eligible) {
    return { ok: false, updated: false, reason: plan.reason, install_kind: plan.installKind };
  }

  const lockPath = getAutoUpdateLockPath({ cachePath: resolvedCachePath });
  const lock = acquireAutoUpdateLock(lockPath, { nowFn });
  if (!lock.acquired) {
    return { ok: false, updated: false, reason: lock.reason, install_kind: plan.installKind };
  }

  try {
    const startTs = nowFn();
    const lockedCache = readUpdateCacheFile(resolvedCachePath);
    const existingAutoUpdatedTo = String(lockedCache.auto_updated_to || '').trim();
    if (existingAutoUpdatedTo && compareVersions(existingAutoUpdatedTo, latestVersion) >= 0) {
      return {
        ok: true,
        updated: false,
        reason: 'already_updated',
        install_kind: plan.installKind,
        auto_updated_to: existingAutoUpdatedTo,
      };
    }

    writeUpdateCacheFile(resolvedCachePath, {
      ...lockedCache,
      auto_update_attempted_version: latestVersion,
      auto_update_attempted_ts: startTs,
    });

    const childEnv = {
      ...env,
      FOLIOFEN_NO_AUTO_UPDATE: '1',
      FOLIOFEN_NO_UPDATE_CHECK: '1',
      DISABLE_AUTOUPDATER: '1',
    };
    const result = await runCommand(plan.bin, plan.args, { cwd: plan.cwd, env: childEnv });
    const finishTs = nowFn();
    const freshCache = readUpdateCacheFile(resolvedCachePath);

    if (result.ok) {
      const installedVersion = readVersion(packageRoot);
      const updatedVersion = installedVersion && compareVersions(installedVersion, latestVersion) >= 0
        ? installedVersion
        : latestVersion;
      writeUpdateCacheFile(resolvedCachePath, {
        ...freshCache,
        auto_update_attempted_version: latestVersion,
        auto_update_attempted_ts: finishTs,
        auto_updated_to: updatedVersion,
        auto_update_error: null,
      });
      return {
        ok: true,
        updated: true,
        install_kind: plan.installKind,
        auto_updated_to: updatedVersion,
        command: `${plan.bin} ${plan.args.join(' ')}`,
      };
    }

    const detail = String(result.stderr || result.stdout || `exit code ${result.exitCode}`)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);
    writeUpdateCacheFile(resolvedCachePath, {
      ...freshCache,
      auto_update_attempted_version: latestVersion,
      auto_update_attempted_ts: finishTs,
      auto_update_error: detail,
    });
    return {
      ok: false,
      updated: false,
      install_kind: plan.installKind,
      error: detail,
    };
  } finally {
    lock.release();
  }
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
  isWritable = isPathWritable,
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
      isWritable,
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
  const childEnv = {
    ...env,
    FOLIOFEN_NO_UPDATE_CHECK: '1',
    FOLIOFEN_NO_AUTO_UPDATE: '1',
    DISABLE_AUTOUPDATER: '1',
  };
  const steps = [];

  if (installKind === 'homebrew') {
    clearUpdateCheckCache({ cachePath: resolvedCachePath });
    return {
      ok: true,
      mode: 'update',
      updated: false,
      action_required: true,
      install_kind: installKind,
      current_version: currentVersion,
      upgrade_command: upgradeCommand,
      message: `Homebrew install detected; run \`${upgradeCommand}\` to upgrade.`,
      steps: [],
    };
  }

  if (installKind === 'npx') {
    const npxRoot = resolveNpxCacheRoot(packageRoot, pathExists);
    if (!npxRoot) {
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
    const npxArgs = ['install', '--no-audit', '--no-fund', '--prefix', npxRoot, `${packageName}@latest`];
    const npxCommand = `npm ${npxArgs.join(' ')}`;
    const installResult = await runCommand('npm', npxArgs, { cwd: npxRoot, env: childEnv });
    steps.push({ step: 'npx_install', command: npxCommand, ...installResult });
    if (!installResult.ok) {
      return {
        ok: false,
        mode: 'update',
        updated: false,
        install_kind: installKind,
        current_version: currentVersion,
        upgrade_command: npxCommand,
        steps,
        error: `Upgrade command failed: ${npxCommand}`,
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
      upgrade_command: npxCommand,
      steps,
    };
  }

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

function parseBackgroundWorkerArgs(argv = []) {
  const options = { backgroundApply: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--background-apply') options.backgroundApply = true;
    else if (arg === '--target-version' && index + 1 < argv.length) options.targetVersion = argv[++index];
    else if (arg === '--package-root' && index + 1 < argv.length) options.packageRoot = argv[++index];
    else if (arg === '--cache-path' && index + 1 < argv.length) options.cachePath = argv[++index];
    else if (arg === '--package-name' && index + 1 < argv.length) options.packageName = argv[++index];
  }
  return options;
}

function isExecutedDirectly(argvEntry, moduleUrl) {
  if (!argvEntry) return false;
  try {
    return realpathSync(argvEntry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return path.resolve(argvEntry) === fileURLToPath(moduleUrl);
  }
}

if (isExecutedDirectly(process.argv[1], import.meta.url)) {
  const workerOptions = parseBackgroundWorkerArgs(process.argv.slice(2));
  if (workerOptions.backgroundApply) {
    runBackgroundAutoUpdate({
      targetVersion: workerOptions.targetVersion,
      packageRoot: workerOptions.packageRoot || PACKAGE_ROOT,
      cachePath: workerOptions.cachePath,
      packageName: workerOptions.packageName || PACKAGE_NAME,
    }).catch(() => {});
  }
}
