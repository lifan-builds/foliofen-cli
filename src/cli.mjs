#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { initLiveHarness } from '../scripts/init-live-harness.mjs';
import { validateLiveHarness } from '../scripts/validate-live-harness.mjs';
import { launchLiveHarness, waitForBrowserDisconnect } from '../scripts/launch-live-harness.mjs';
import { loadScopedClinicalRecords } from './core/record-exports.js';
import { inspectAgentJsonlExportFile } from './core/export-inspect.js';
import { runAgentExportWorkflow } from './core/agent-export-workflow.js';
import { normalizeSyncCategories } from './core/sync-route-classifier.js';
import {
  DEFAULT_ATTACHMENTS_DIR,
  DEFAULT_ENV_PATH,
  DEFAULT_LIVE_PROFILE_DIR,
  DEFAULT_TIMEOUT_SECONDS,
  resolveMyChartPaths,
} from './core/paths.js';
import {
  closeBrowserSession,
  openBrowserSession,
  triggerRawDeepSync,
} from './browser/sync-api.js';
import {
  loginToMyChartWithEnv,
  switchMyChartProxyContext,
} from './browser/mychart-auth.js';
import { loadEnvironmentFile } from './core/env.js';
import { formatSyntheticDemo } from './core/demo.js';
import {
  buildClinicalBrief,
  formatClinicalBriefMarkdown,
} from './core/clinical-brief.js';
import { runStdioMcpServer } from './core/mcp-server.js';
import { IssueValidationError, reportIssue } from './core/issue-report.js';
import { writePrivateFile } from './core/private-files.js';
import {
  compareVersions,
  getUpdateStatus,
  isAutoUpdateDisabled,
  isUpdateCheckDisabled,
  markUpdateNotified,
  maybeTriggerAutoUpdate,
  runUpdate,
} from './core/update.js';

export const ATTRIBUTION = 'Based on Foliofen CLI by lifan-builds (https://github.com/lifan-builds/foliofen-cli)';
const GITHUB_STAR_LINE = 'Star on GitHub: https://github.com/lifan-builds/foliofen-cli';

function usage() {
  return `Usage:
  foliofen-cli demo
  foliofen-cli --version
  foliofen-cli update [--check] [--json]
  foliofen-cli brief [--format md|json] [--days N|--start-date YYYY-MM-DD --end-date YYYY-MM-DD] [--demo] [--patient TEXT] [--patient-key KEY] [--patient-label-exact TEXT] [--source-host HOST] [--output PATH] [--json-summary] [--store PATH] [--data-dir PATH]
  foliofen-cli mcp [--demo] [--patient TEXT] [--patient-key KEY] [--patient-label-exact TEXT] [--source-host HOST] [--store PATH] [--data-dir PATH]
  foliofen-cli report-issue --category bug|wrong_behavior|missing_feature|compatibility|docs|other --title TEXT --description TEXT [--tool-name NAME] [--version VER] [--diagnostics TEXT] [--confirm] [--json]
  foliofen-cli browser start [--visible|--headless] [--profile PATH] [--data-dir PATH] [--url URL]
  foliofen-cli browser check
  foliofen-cli browser validate
  foliofen-cli browser ensure [--headless|--visible] [--validate] [--wait] [--timeout-seconds N] [--profile PATH] [--data-dir PATH] [--url URL]
  foliofen-cli sync [--login] [--categories visits,test-results,imaging] [--require-active-patient TEXT] [--exhaustive] [--max-broad-pages N] [--seed-url URL] [--force] [--max-pages N] [--max-records N] [--switch-patient TEXT]
  foliofen-cli records list [--demo] [--patient-label-exact TEXT] [--source-host HOST] [--category TEXT] [--query TEXT] [--start-date YYYY-MM-DD] [--end-date YYYY-MM-DD] [--json] [--store PATH] [--data-dir PATH]
  foliofen-cli records show --id ID [--demo] [--json] [--store PATH] [--data-dir PATH]
  foliofen-cli export markdown [--sync] [--latest-day|--since-last-pull --pull-state PATH|--days N|--start-date YYYY-MM-DD --end-date YYYY-MM-DD|--all] [--require-active-patient TEXT] [--patient TEXT] [--patient-key KEY] [--patient-label-exact TEXT] [--source-host HOST] [--output PATH|--output-dir PATH] [--json-summary] [--store PATH] [--data-dir PATH]
  foliofen-cli export jsonl [--sync] [--latest-day|--since-last-pull --pull-state PATH|--days N|--start-date YYYY-MM-DD --end-date YYYY-MM-DD|--all] [--require-active-patient TEXT] [--patient TEXT] [--patient-key KEY] [--patient-label-exact TEXT] [--source-host HOST] [--output PATH|--output-dir PATH] [--json-summary] [--store PATH] [--data-dir PATH]
  foliofen-cli export inspect FILE [--json]
`;
}

function parseOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} requires a value.`);
      return argv[index];
    };
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--visible') options.headless = false;
    else if (arg === '--headless') options.headless = true;
    else if (arg === '--profile') options.profileDir = path.resolve(next());
    else if (arg === '--data-dir') options.dataDir = path.resolve(next());
    else if (arg === '--url') options.url = next();
    else if (arg === '--sync') options.sync = true;
    else if (arg === '--login') options.login = true;
    else if (arg === '--env-file') options.envFile = path.resolve(next());
    else if (arg === '--categories') options.categories = next().split(',').map((item) => item.trim()).filter(Boolean);
    else if (arg === '--seed-url') {
      if (!options.seedUrls) options.seedUrls = [];
      options.seedUrls.push(next());
    }
    else if (arg === '--force') options.force = true;
    else if (arg === '--max-pages') options.maxPages = Number(next());
    else if (arg === '--max-records') options.maxRecords = Number(next());
    else if (arg === '--max-broad-pages') options.maxBroadPages = Number(next());
    else if (arg === '--exhaustive') options.exhaustive = true;
    else if (arg === '--require-active-patient') options.requireActivePatient = next();
    else if (arg === '--switch-patient') options.switchPatient = next();
    else if (arg === '--timeout-seconds') options.timeoutSeconds = Number(next());
    else if (arg === '--max-sync-age-minutes') options.maxSyncAgeMinutes = Number(next());
    else if (arg === '--patient') options.patient = next();
    else if (arg === '--patient-label-exact') options.patientLabelExact = next();
    else if (arg === '--patient-key') options.patientKey = next();
    else if (arg === '--source-host') options.sourceHost = next();
    else if (arg === '--category') options.category = next();
    else if (arg === '--query') options.query = next();
    else if (arg === '--start-date') options.startDate = next();
    else if (arg === '--end-date') options.endDate = next();
    else if (arg === '--latest-day') options.latestDay = true;
    else if (arg === '--since-last-pull') options.sinceLastPull = true;
    else if (arg === '--allow-stale-export') options.allowStaleExport = true;
    else if (arg === '--days') options.days = Number(next());
    else if (arg === '--all') options.all = true;
    else if (arg === '--output') options.output = path.resolve(next());
    else if (arg === '--input') options.input = path.resolve(next());
    else if (arg === '--output-dir') options.outputDir = path.resolve(next());
    else if (arg === '--pull-state') options.pullStatePath = path.resolve(next());
    else if (arg === '--store' || arg === '--store-path') options.storePath = path.resolve(next());
    else if (arg === '--json-summary') options.jsonSummary = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--check') options.check = true;
    else if (arg === '--validate') options.validate = true;
    else if (arg === '--wait') options.wait = true;
    else if (arg === '--id') options.id = next();
    else if (arg === '--demo') options.demo = true;
    else if (arg === '--format') options.format = next();
    else if (arg === '--title') options.title = next();
    else if (arg === '--description') options.description = next();
    else if (arg === '--tool-name') options.toolName = next();
    else if (arg === '--version') options.version = next();
    else if (arg === '--diagnostics' || arg === '--redacted-diagnostics') options.redactedDiagnostics = next();
    else if (arg === '--confirm' || arg === '--confirmed-by-user') options.confirmedByUser = true;
    else if (!arg.startsWith('-')) {
      if (!options._) options._ = [];
      options._.push(arg);
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

function applyRuntimePathDefaults(options = {}) {
  if (!options.dataDir) return options;
  const resolved = resolveMyChartPaths({ dataDir: options.dataDir });
  process.env.MYCHART_CLI_HOME = resolved.dataHome;
  options.profileDir ||= resolved.profileDir;
  options.storePath ||= resolved.storePath;
  options.attachmentsDir ||= resolved.attachmentsDir;
  options.envFile ||= resolved.envPath;
  return options;
}

async function withSession(options, callback) {
  const session = await openBrowserSession({
    profileDir: options.profileDir || DEFAULT_LIVE_PROFILE_DIR,
    timeoutSeconds: options.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS,
  });
  try {
    return await callback(session);
  } finally {
    await closeBrowserSession(session);
  }
}

async function commandBrowser(subcommand, options) {
  if (subcommand === 'start' || subcommand === 'ensure') {
    await loadEnvironmentFile({ envPath: options.envFile || DEFAULT_ENV_PATH });
  }
  if (subcommand === 'start') {
    if (options.profileDir) process.env.AWESOME_MYCHART_PROFILE_DIR = options.profileDir;
    const result = await initLiveHarness({
      headless: options.headless === true,
      mychartUrl: options.url,
    });
    if (process.stderr.isTTY) process.stderr.write(`${GITHUB_STAR_LINE}\n`);
    await waitForBrowserDisconnect(result.browser);
    return;
  }
  if (subcommand === 'check' || subcommand === 'validate') {
    if (options.profileDir) process.env.AWESOME_MYCHART_PROFILE_DIR = options.profileDir;
    const requireAuth = subcommand === 'validate';
    const validation = await validateLiveHarness({
      requireAuth,
      profileDir: options.profileDir,
    });
    printBrowserStatus(validation, { requireAuth });
    if (!validation.ok) process.exitCode = 1;
    return;
  }
  if (subcommand === 'ensure') {
    const result = await ensureBrowserHarness(options);
    printBrowserStatus(result.validation, { requireAuth: options.validate !== false });
    if (!result.validation.ok) process.exitCode = 1;
    detachLaunchedBrowserForOneShot(result.launched);
    return;
  }
  throw new Error(`Unknown browser command: ${subcommand || ''}`);
}

function printBrowserStatus(validation, { requireAuth = false } = {}) {
  console.log(JSON.stringify({
    ok: validation.ok,
    browserOk: validation.browserOk,
    mychartOpen: validation.mychartOpen,
    authStatus: validation.authStatus,
    patientContext: validation.patientContext ? 'detected' : null,
    needsMfa: validation.needsMfa,
    endpoint: validation.endpoint,
    mychartTabCount: validation.mychartTabs.length,
    errors: validation.errors.map(sanitizeStatusText),
    requireAuth,
  }, null, 2));
}

function sanitizeStatusText(value = '') {
  return String(value || '').replace(/https?:\/\/\S+/gi, '[portal-url]');
}

async function ensureBrowserHarness(options = {}) {
  if (options.profileDir) process.env.AWESOME_MYCHART_PROFILE_DIR = options.profileDir;
  const requireAuth = options.validate !== false;
  const validateHarness = () => validateLiveHarness({
    requireAuth,
    profileDir: options.profileDir,
  }).catch((error) => ({
    ok: false,
    browserOk: false,
    mychartOpen: false,
    authStatus: 'unreachable',
    patientContext: null,
    needsMfa: false,
    errors: [error.message],
    endpoint: '',
    mychartTabs: [],
  }));
  let launched = null;
  let validation = await validateHarness();

  if (!validation.browserOk) {
    launched = await launchLiveHarness({
      headless: options.headless !== false,
      mychartUrl: options.url,
      pipe: false,
    });
  }

  const timeoutMs = (options.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS) * 1000;
  const startedAt = Date.now();
  do {
    validation = await validateHarness();
    if (validation.ok || !options.wait) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  } while (Date.now() - startedAt < timeoutMs);

  await launched?.browser?.disconnect();
  return { started: Boolean(launched), launched, validation };
}

function printSyncProgress(progress) {
  console.error(
    `Sync: running; pages ${progress.pagesVisited || 0}/${progress.pagesPlanned || 0}; records ${progress.recordsSaved || 0}; errors ${(progress.errors || []).length}`,
  );
}

export function detachLaunchedBrowserForOneShot(launched) {
  const processHandle = launched?.browser?.process?.();
  processHandle?.unref?.();
  for (const stream of processHandle?.stdio || []) {
    stream?.unref?.();
  }
}

async function commandSync(options) {
  options.categories = normalizeSyncCategories(options.categories || []);
  for (const [flag, value] of [
    ['--max-pages', options.maxPages],
    ['--max-records', options.maxRecords],
    ['--max-broad-pages', options.maxBroadPages],
    ['--timeout-seconds', options.timeoutSeconds],
  ]) {
    if (value !== undefined && (!Number.isFinite(value) || value < 1)) {
      throw new Error(`${flag} must be a positive number.`);
    }
  }
  await withSession(options, async ({ browser, page, session }) => {
    if (options.login) {
      await loadEnvironmentFile({ envPath: options.envFile || DEFAULT_ENV_PATH });
      const login = await loginToMyChartWithEnv(browser, {
        session,
        timeoutSeconds: options.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS,
      });
      console.error(`MyChart login status: ${login.status}`);
      if (!['logged_in', 'already_logged_in'].includes(login.status)) {
        throw new Error(`MyChart login did not complete automatically: ${login.status}`);
      }
    }
    if (options.switchPatient) {
      const proxy = await switchMyChartProxyContext(browser, {
        session,
        patient: options.switchPatient,
        timeoutSeconds: options.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS,
      });
      console.error(`MyChart patient context: ${proxy.status}`);
    }
    const status = await triggerRawDeepSync(page, {
      browser,
      session,
      force: options.force,
      categories: options.categories,
      seedUrls: options.seedUrls,
      maxRecords: options.maxRecords,
      maxPages: options.maxPages,
      maxBroadPages: options.maxBroadPages,
      exhaustive: options.exhaustive,
      requireActivePatient: options.requireActivePatient,
      profileDir: options.profileDir || DEFAULT_LIVE_PROFILE_DIR,
      storePath: options.storePath,
      attachmentsDir: options.attachmentsDir || DEFAULT_ATTACHMENTS_DIR,
      timeoutSeconds: options.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS,
      onProgress: printSyncProgress,
    });
    console.log(JSON.stringify(status, null, 2));
  });
}

async function commandRecords(subcommand, options) {
  const { cards, records, recordsById } = await loadScopedClinicalRecords({
    demo: options.demo,
    storePath: options.storePath,
    patient: options.patient,
    patientLabelExact: options.patientLabelExact,
    patientKey: options.patientKey,
    sourceHost: options.sourceHost,
    category: options.category,
    query: options.query,
    days: options.days,
    startDate: options.startDate,
    endDate: options.endDate,
  });
  if (subcommand === 'list') {
    const rows = cards.map((card) => ({
      id: card.id,
      patient: card.patient?.label || '',
      category: card.category || '',
      recordType: card.recordType || '',
      date: card.date || '',
      title: card.title || '',
      sourceUrl: card.sourceUrl || recordsById.get(card.id)?.sourceUrl || '',
    }));
    if (options.json) console.log(JSON.stringify(rows, null, 2));
    else rows.forEach((row) => console.log(`${row.date || 'undated'}\t${row.category}\t${row.patient}\t${row.title}\t${row.id}`));
    return;
  }
  if (subcommand === 'show') {
    if (!options.id) throw new Error('records show requires --id.');
    const record = records.find((item) => item.id === options.id);
    if (!record) throw new Error(`No record found for id ${options.id}.`);
    if (options.json) console.log(JSON.stringify(record, null, 2));
    else console.log(record.rawText || record.clinicalText || record.summary || '');
    return;
  }
  throw new Error(`Unknown records command: ${subcommand || ''}`);
}

async function commandExport(subcommand, options) {
  if (subcommand === 'inspect') {
    const inputPath = options.input || (options._?.[0] ? path.resolve(options._[0]) : '');
    if (!inputPath) throw new Error('export inspect requires FILE.');
    const inspection = await inspectAgentJsonlExportFile(inputPath);
    if (options.json) {
      console.log(JSON.stringify(inspection, null, 2));
      return;
    }
    printExportInspection(inspection);
    return;
  }
  if (!['markdown', 'jsonl'].includes(subcommand)) throw new Error(`Unknown export command: ${subcommand || ''}`);
  const summary = await runAgentExportWorkflow({
    ...options,
    format: subcommand,
    outputPath: options.output,
    onSyncProgress: printSyncProgress,
    onSyncRetry: ({ attempt, error }) => {
      console.error(`Sync transient browser-frame error; retry ${attempt}: ${error.message}`);
    },
  });
  if (options.jsonSummary) {
    console.log(JSON.stringify(sanitizeJsonSummary(summary), null, 2));
    return;
  }
  if (summary.login) console.error(`MyChart login status: ${summary.login.status}`);
  if (summary.proxy) console.error(`MyChart patient context: ${summary.proxy.status}${summary.proxy.text ? ` (${summary.proxy.text})` : ''}`);
  if (summary.sync) {
    console.error(`Sync complete: records saved ${summary.sync.recordsSaved}; errors ${summary.sync.errorCount}.`);
  }
  console.log(`Wrote ${summary.recordCount} record(s) to ${summary.outputPath}`);
  console.log(`Stored records available: ${summary.stored.recordCount}; index cards available: ${summary.stored.indexCardCount}`);
  if (summary.lastDeepSyncAt) console.log(`Last deep sync: ${summary.lastDeepSyncAt}`);
  if (summary.pullState?.updated) console.log(`Updated pull state: ${summary.pullState.lastClinicalDate}`);
  if (summary.safeSummary) printSafeSummary(summary.safeSummary);
}

function sanitizeJsonSummary(summary = {}) {
  return {
    ...summary,
    outputPath: summary.outputPath ? '[private output path]' : '',
    pullState: summary.pullState
      ? {
          ...summary.pullState,
          ...(summary.pullState.path ? { path: '[private pull-state path]' } : {}),
        }
      : null,
  };
}

function printExportInspection(inspection) {
  console.log(`File: ${inspection.file}`);
  console.log(`Records: ${inspection.recordCount}`);
  console.log(`Chunks: ${inspection.chunkCount}`);
  console.log(`Clinical date range: ${inspection.clinicalDateRange.startDate || 'unknown'} to ${inspection.clinicalDateRange.endDate || 'unknown'}`);
  console.log(`Latest clinical date: ${inspection.latestDate || 'unknown'}`);
  console.log(`Categories: ${formatCounts(inspection.categories) || 'none'}`);
  console.log(`Source hosts: ${formatCounts(inspection.sourceHosts) || 'none'}`);
  console.log(`Duplicate source/analyte/date-range keys: ${inspection.duplicateCounts.totalDuplicateRecords}`);
  if (inspection.topRecordTitles.length) {
    console.log('Top record titles:');
    for (const row of inspection.topRecordTitles) console.log(`  ${row.count} ${row.title}`);
  }
}

function printSafeSummary(summary) {
  console.log(`Latest clinical date: ${summary.latestClinicalDate || 'unknown'}`);
  if (summary.categories.length) console.log(`Categories: ${summary.categories.map((item) => `${item.category} (${item.count})`).join(', ')}`);
}

function formatCounts(counts = {}) {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, count]) => `${key} (${count})`)
    .join(', ');
}

export async function maybePrintUpdateNotice({
  stderr = process.stderr,
  jsonOutput = false,
  ...statusOptions
} = {}) {
  if (jsonOutput || !stderr?.isTTY) return false;
  const status = await getUpdateStatus({ cachedOnly: true, ...statusOptions });
  if (status.auto_updated_to && compareVersions(status.auto_updated_to, status.current_version) > 0) {
    stderr.write(
      `Updated foliofen-cli to v${status.auto_updated_to} in the background (active on next run).\n`,
    );
    markUpdateNotified(status.auto_updated_to, {
      cachePath: statusOptions.cachePath,
      homeDir: statusOptions.homeDir,
      nowFn: statusOptions.nowFn,
    });
    return true;
  }
  if (!status.should_notify || !status.latest_version) return false;
  stderr.write(
    `Update available: foliofen-cli v${status.current_version} -> v${status.latest_version} · ${status.upgrade_command}\n`,
  );
  markUpdateNotified(status.latest_version, {
    cachePath: statusOptions.cachePath,
    homeDir: statusOptions.homeDir,
    nowFn: statusOptions.nowFn,
  });
  return true;
}

async function withInteractiveUpdateNotice(jsonOutput, fn) {
  const canNotify = !jsonOutput && Boolean(process.stderr.isTTY);
  let bgController = null;
  let bgPromise = null;
  if (!isUpdateCheckDisabled()) {
    bgController = new AbortController();
    bgPromise = getUpdateStatus({ signal: bgController.signal }).catch(() => null);
  }
  let succeeded = false;
  try {
    const result = await fn();
    succeeded = true;
    return result;
  } finally {
    let latestStatus = null;
    if (bgPromise && bgController) {
      if (succeeded) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            bgController.abort();
            resolve();
          }, 50);
          timer.unref?.();
          bgPromise
            .then((value) => {
              latestStatus = value;
            })
            .finally(() => {
              clearTimeout(timer);
              resolve();
            });
        });
      } else {
        bgController.abort();
      }
    }
    if (succeeded && !isAutoUpdateDisabled()) {
      maybeTriggerAutoUpdate({ status: latestStatus || undefined });
    }
    if (succeeded && canNotify) {
      await maybePrintUpdateNotice({ jsonOutput }).catch(() => {});
    }
  }
}

async function commandUpdate(options = {}) {
  const result = await runUpdate({ checkOnly: Boolean(options.check) });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return result;
  }
  if (result.mode === 'check') {
    if (!result.ok) {
      console.error(`Update check failed: ${result.error}`);
      process.exitCode = 1;
      return result;
    }
    if (result.update_available) {
      console.log(`Update available: foliofen-cli v${result.current_version} -> v${result.latest_version}`);
      console.log(`Install kind: ${result.install_kind}`);
      console.log(`Upgrade: ${result.upgrade_command}`);
    } else {
      console.log(`foliofen-cli v${result.current_version} is up to date (latest: v${result.latest_version}).`);
    }
    return result;
  }
  if (!result.ok) {
    console.error(`Update failed: ${result.error}`);
    for (const step of result.steps || []) {
      console.error(`  • ${step.step}: ${step.ok ? 'OK' : 'FAILED'}`);
    }
    process.exitCode = 1;
    return result;
  }
  if (result.action_required) {
    console.log(result.message);
    return result;
  }
  const versionSuffix = result.new_version ? ` (v${result.new_version})` : '';
  console.log(`foliofen-cli updated${versionSuffix}.`);
  for (const step of result.steps || []) {
    console.log(`  • ${step.step}: ${step.ok ? 'OK' : 'FAILED'}`);
  }
  return result;
}

async function commandBrief(options = {}) {
  const rawFormat = options.format
    ? String(options.format).trim().toLowerCase()
    : (options.json ? 'json' : 'md');
  if (!['md', 'markdown', 'json'].includes(rawFormat)) {
    throw new Error(`Unsupported brief format: ${options.format}. Expected md or json.`);
  }
  const format = rawFormat === 'json' ? 'json' : 'md';
  const brief = await buildClinicalBrief({
    ...options,
    storePath: options.storePath || options.input,
  });
  const content = format === 'json'
    ? `${JSON.stringify(brief, null, 2)}\n`
    : formatClinicalBriefMarkdown(brief);

  if (options.output) await writePrivateFile(options.output, content, 'utf8');
  if (options.jsonSummary) {
    console.log(JSON.stringify({
      outputPath: options.output ? '[private output path]' : '',
      format,
      recordCount: brief.scope.totalMatchingRecords,
      labTrendCount: brief.labTrends.length,
      medicationCount: brief.medications.length,
      visitCount: brief.visits.length,
      questionCount: brief.visitPrepQuestions.length,
    }, null, 2));
  } else if (options.output) {
    console.log(`Wrote ${format.toUpperCase()} clinical brief (${brief.scope.totalMatchingRecords} record(s)) to ${options.output}`);
  } else {
    process.stdout.write(content);
  }
  return brief;
}

async function commandReportIssue(options = {}, issueOptions = {}) {
  const payload = {
    category: options.category,
    title: options.title,
    description: options.description,
    ...(options.toolName !== undefined ? { toolName: options.toolName } : {}),
    ...(options.version !== undefined ? { version: options.version } : {}),
    ...(options.redactedDiagnostics !== undefined
      ? { redactedDiagnostics: options.redactedDiagnostics }
      : {}),
    confirmedByUser: Boolean(options.confirmedByUser),
  };
  const result = await reportIssue(payload, issueOptions);
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (result.status === 'submitted') {
    console.log(`Created GitHub issue #${result.issueNumber}: ${result.issueUrl}`);
    return result;
  }
  if (result.status === 'gh_unavailable') {
    console.log(`GitHub CLI submission unavailable (${result.reason}).`);
    console.log(`Open pre-filled issue URL: ${result.githubIssueUrl}`);
    if (result.urlTruncated) {
      console.log('Note: URL was truncated to 6000 characters; paste the full draft body from --json if needed.');
    }
    return result;
  }
  console.log(`Draft ready (${result.draft.labels.join(', ')}): ${result.draft.title}`);
  console.log(`GitHub issue URL: ${result.githubIssueUrl}`);
  console.log(`gh CLI submission available: ${result.canSubmitViaGh ? 'yes' : 'no'}`);
  console.log('Review the draft to verify zero PHI, secrets, or PII, then re-run with --confirm or open the URL above.');
  return result;
}

export async function main(argv = process.argv.slice(2), runtimeOptions = {}) {
  const [command, subcommand] = argv;
  if (command === '--version' || command === '-v') {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`foliofen-cli ${version}\n${ATTRIBUTION}\nLicense: AGPL-3.0-only with Section 7 attribution terms (ATTRIBUTION.md)\n`);
    return;
  }
  const hasSubcommand = ['browser', 'records', 'export'].includes(command);
  const commandHelp = (hasSubcommand || ['brief', 'mcp', 'update', 'report-issue'].includes(command))
    && ['help', '--help', '-h'].includes(subcommand);
  if (!command || command === '--help' || command === '-h' || commandHelp) {
    process.stdout.write(usage());
    return;
  }
  const options = parseOptions(argv.slice(hasSubcommand ? 2 : 1));
  if (options.help) {
    process.stdout.write(usage());
    return;
  }
  const supportsJsonSummary = command === 'brief'
    || (command === 'export' && ['markdown', 'jsonl'].includes(subcommand));
  if (options.jsonSummary && !supportsJsonSummary) {
    throw new Error('--json-summary is supported by brief, export markdown, and export jsonl.');
  }
  if (command === 'update') return commandUpdate(options);
  if (command === 'report-issue') return commandReportIssue(options, runtimeOptions.issueOptions);
  if (command === 'brief') {
    if (options.demo) return commandBrief(options);
    applyRuntimePathDefaults(options);
    const isJson = Boolean(
      options.json
      || options.jsonSummary
      || String(options.format || '').trim().toLowerCase() === 'json',
    );
    return withInteractiveUpdateNotice(isJson, () => commandBrief(options));
  }
  if (command === 'mcp') {
    if (!options.demo) applyRuntimePathDefaults(options);
    return runStdioMcpServer({
      ...options,
      storePath: options.storePath || options.input,
    });
  }
  if (command === 'demo') {
    process.stdout.write(`${formatSyntheticDemo()}\n`);
    if (process.stdout.isTTY) process.stdout.write(`\n${GITHUB_STAR_LINE}\n`);
    return;
  }
  applyRuntimePathDefaults(options);
  const jsonOutput = Boolean(options.json || options.jsonSummary);
  if (command === 'sync') return withInteractiveUpdateNotice(jsonOutput, () => commandSync(options));
  if (command === 'browser') return withInteractiveUpdateNotice(jsonOutput, () => commandBrowser(subcommand, options));
  if (command === 'records') return withInteractiveUpdateNotice(jsonOutput, () => commandRecords(subcommand, options));
  if (command === 'export') return withInteractiveUpdateNotice(jsonOutput, () => commandExport(subcommand, options));
  throw new Error(`Unknown command: ${command}`);
}

const invokedUrl = process.argv[1] ? pathToFileURL(realPathOrOriginal(process.argv[1])).href : null;

function realPathOrOriginal(value) {
  try {
    return realpathSync(value);
  } catch {
    return value;
  }
}

if (import.meta.url === invokedUrl) {
  main().catch((error) => {
    if (error instanceof IssueValidationError && process.argv.includes('--json')) {
      console.error(JSON.stringify({ error: error.toPayload() }, null, 2));
    } else {
      console.error(error.message);
    }
    process.exit(1);
  });
}
