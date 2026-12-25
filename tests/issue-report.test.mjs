// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { main as runCliMain } from '../src/cli.mjs';
import {
  buildGithubIssueUrl,
  buildRedactedDiagnostics,
  detectSensitiveOrPhi,
  GITHUB_ISSUE_NEW_URL,
  ISSUE_REPORT_CATEGORIES,
  ISSUE_REPORT_LIMITS,
  IssueValidationError,
  MAX_GITHUB_ISSUE_URL_LENGTH,
  parseIssueReportInput,
  redactHomePaths,
  reportIssue,
} from '../src/core/issue-report.js';
import { createFoliofenMcpServer, MCP_TOOLS } from '../src/core/mcp-server.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'src', 'cli.mjs');
const PACKAGE_VERSION = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;

test('parseIssueReportInput validates all categories, auto-populates version and diagnostics, and preserves clean synthetic reports', () => {
  for (const category of ISSUE_REPORT_CATEGORIES) {
    const parsed = parseIssueReportInput(
      {
        category,
        title: `  ${category}: lab reference range comparator  `,
        description:
          '  Reproducible with Demo Patient on mychart.example.org (2026-04-01): get_lab_trends skips <= 100 mg/dL bounds. Mentioning MRN parsing and DOB columns without values is safe.  ',
        toolName: '  get_lab_trends  ',
      },
      { homeDir: '/Users/alice' },
    );

    assert.equal(parsed.category, category);
    assert.equal(parsed.title, `${category}: lab reference range comparator`);
    assert.equal(parsed.toolName, 'get_lab_trends');
    assert.equal(parsed.version, PACKAGE_VERSION);
    assert.equal(parsed.confirmedByUser, false);
    assert.match(parsed.redactedDiagnostics, new RegExp(`@lifan-builds/foliofen-cli@${PACKAGE_VERSION.replace(/\./g, '\\.')}`));
    assert.doesNotMatch(parsed.redactedDiagnostics, /\/Users\/alice/);
  }
});

test('parseIssueReportInput enforces 16 KiB max payload, required fields, length limits, and control character rules', () => {
  const invalidPayloads = [
    { label: 'non-object', payload: null, field: 'payload' },
    { label: 'array', payload: [], field: 'payload' },
    {
      label: 'payload > 16 KiB',
      payload: {
        category: 'bug',
        title: 'Oversized payload test',
        description: 'a'.repeat(17000),
      },
      field: 'payload',
      reason: 'payload_too_large',
    },
    {
      label: 'unexpected field',
      payload: {
        category: 'bug',
        title: 'Valid title',
        description: 'Valid description with enough text.',
        extra: true,
      },
      field: 'extra',
    },
    {
      label: 'invalid category',
      payload: {
        category: 'feature_request',
        title: 'Valid title',
        description: 'Valid description with enough text.',
      },
      field: 'category',
    },
    {
      label: 'short title',
      payload: {
        category: 'bug',
        title: 'ab',
        description: 'Valid description with enough text.',
      },
      field: 'title',
    },
    {
      label: 'long title',
      payload: {
        category: 'bug',
        title: 't'.repeat(ISSUE_REPORT_LIMITS.titleMax + 1),
        description: 'Valid description with enough text.',
      },
      field: 'title',
    },
    {
      label: 'multiline title',
      payload: {
        category: 'bug',
        title: 'Line one\nLine two',
        description: 'Valid description with enough text.',
      },
      field: 'title',
    },
    {
      label: 'short description',
      payload: {
        category: 'bug',
        title: 'Valid title',
        description: 'too short',
      },
      field: 'description',
    },
    {
      label: 'long description',
      payload: {
        category: 'bug',
        title: 'Valid title',
        description: 'd'.repeat(ISSUE_REPORT_LIMITS.descriptionMax + 1),
      },
      field: 'description',
    },
    {
      label: 'long toolName',
      payload: {
        category: 'bug',
        title: 'Valid title',
        description: 'Valid description with enough text.',
        toolName: 'x'.repeat(ISSUE_REPORT_LIMITS.toolNameMax + 1),
      },
      field: 'toolName',
    },
    {
      label: 'long version',
      payload: {
        category: 'bug',
        title: 'Valid title',
        description: 'Valid description with enough text.',
        version: '1'.repeat(ISSUE_REPORT_LIMITS.versionMax + 1),
      },
      field: 'version',
    },
    {
      label: 'long redactedDiagnostics',
      payload: {
        category: 'bug',
        title: 'Valid title',
        description: 'Valid description with enough text.',
        redactedDiagnostics: 'r'.repeat(ISSUE_REPORT_LIMITS.redactedDiagnosticsMax + 1),
      },
      field: 'redactedDiagnostics',
    },
    {
      label: 'non-boolean confirmedByUser',
      payload: {
        category: 'bug',
        title: 'Valid title',
        description: 'Valid description with enough text.',
        confirmedByUser: 'true',
      },
      field: 'confirmedByUser',
    },
  ];

  for (const { label, payload, field, reason } of invalidPayloads) {
    assert.throws(
      () => parseIssueReportInput(payload),
      (err) => {
        assert.ok(err instanceof IssueValidationError, `${label} must throw IssueValidationError`);
        assert.equal(err.code, 'VALIDATION_ERROR');
        assert.equal(err.field, field, `${label} expected field ${field}, got ${err.field}`);
        if (reason) assert.equal(err.reason, reason);
        return true;
      },
    );
  }
});

test('Single Boundary Sanitizer hard-rejects standard secrets, PII, and raw home paths without silent stripping', () => {
  const samples = [
    ['private key', ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ') + '\nMIIEpAIBAAKCAQEA'],
    ['postgres URI', 'Failed connecting to postgres://admin:s3cr3t@db.internal:5432/records'],
    ['redis URI', 'Cache url rediss://default:p4ssw0rd@redis.internal:6379/0 timed out'],
    ['Bearer header', 'Header Bearer abcdef1234567890xyz failed with 401'],
    ['Cookie header', 'Sent Cookie: session_id=deadbeef123456; csrf=xyz987 in request'],
    ['OpenAI key', 'Key sk-proj-abcdefghijklmnopqrstuvwxyz123456 leaked in stdout'],
    ['GitHub PAT', 'Token ghp_1234567890abcdefghij1234567890abcdef appeared in log'],
    ['AWS key', 'Found AKIAIOSFODNN7EXAMPLE inside error trace'],
    ['Slack token', 'Webhook xoxb-1234567890-abcdefghijklm failed'],
    ['JWT', 'Decoded eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'],
    ['email', 'Reply to alice.smith@example.com with reproduction details'],
    ['SSN', 'User entered 123-45-6789 in form field'],
    ['Visa card', 'Account 4111-1111-1111-1111 failed during export'],
    ['Amex card', 'Account 3782 822463 10005 appeared in fixture'],
    ['continuous 16-digit account', 'Number 5425233430109903 caused parser crash'],
    ['US phone parens', 'Clinic callback (415) 555-0199 printed on footer'],
    ['US phone dashes', 'Callback number 415-555-0199 shown in visit card'],
    ['international phone', 'Phone +44 20 7946 0958 included in header'],
    ['macOS home path', 'Read failed at /Users/alice/Library/Application Support/mychart-cli/store.json'],
    ['Linux home path', 'Read failed at /home/bob/.config/mychart-cli/store.json'],
    ['Windows home path', 'Read failed at C:\\Users\\carol\\AppData\\Local\\mychart-cli\\store.json'],
  ];

  for (const [label, text] of samples) {
    const match = detectSensitiveOrPhi(text);
    assert.ok(match, `Expected sensitive match for ${label}`);
    assert.equal(match.category, 'secret_or_pii', `Expected secret_or_pii for ${label}`);
    assert.throws(
      () => parseIssueReportInput({
        category: 'bug',
        title: 'Boundary sanitizer regression check',
        description: text,
      }),
      (err) => {
        assert.ok(err instanceof IssueValidationError);
        assert.equal(err.code, 'VALIDATION_ERROR');
        assert.equal(err.field, 'description');
        assert.equal(err.reason, 'sensitive_data');
        return true;
      },
      `Should hard-reject ${label}`,
    );
  }
});

test('Single Boundary Sanitizer hard-rejects strict PHI guards (MRN, DOB+identifier, clinical note excerpts, patient portal IDs)', () => {
  const phiSamples = [
    ['MRN colon', 'Sync failed for MRN: 8842109 on visits page'],
    ['Medical Record Number', 'Export dropped Medical Record Number #A998877 from header'],
    ['DOB with patient identifier', 'Patient: Jane Doe, DOB: 1985-04-12 failed to sync'],
    ['DOB slash date', 'Export failed for member DOB 04/12/1985 after login'],
    ['born with identifier', 'Patient chart 445566 born on Mar 15, 1990 had missing labs'],
    ['named patient with date', 'Patient Name: Alice Smith visited clinic on 2026-04-01'],
    ['Chief Complaint note excerpt', 'Chief Complaint: persistent chest pain and shortness of breath for 3 days'],
    ['Assessment and Plan excerpt', 'Assessment and Plan: continue metformin 500mg BID and recheck A1c'],
    ['HPI demographic excerpt', 'Extracted note starts with 45 year-old female presents with knee swelling'],
    ['Clinician signature excerpt', 'Electronically signed by Dr. Jane Smith, MD on 04/12/2026'],
    ['MyChart lab value excerpt', 'Parser missed Your value is 7.4 % High on test results card'],
    ['CSN portal ID', 'Visit fetch timed out on CSN: 987654321 during deep sync'],
    ['Patient Portal ID', 'Sync failed for Patient Portal ID: P-448210 after switching context'],
    ['Epic query param ID', 'Route failed at /mychart/app/test-results/details?eorderid=99887766'],
    ['Real MyChart portal URL', 'Login loop at https://mychart.stanfordhealthcare.org/mychart/app/visits/list'],
  ];

  for (const [label, text] of phiSamples) {
    const match = detectSensitiveOrPhi(text);
    assert.ok(match, `Expected PHI match for ${label}`);
    assert.equal(match.category, 'phi', `Expected phi category for ${label}, got ${match.category}`);
    assert.throws(
      () => parseIssueReportInput({
        category: 'compatibility',
        title: 'Strict PHI guard test',
        description: text,
      }),
      (err) => {
        assert.ok(err instanceof IssueValidationError);
        assert.equal(err.code, 'VALIDATION_ERROR');
        assert.equal(err.reason, 'phi_detected');
        return true;
      },
      `Should hard-reject PHI sample: ${label}`,
    );
  }
});

test('diagnostics auto-redaction replaces OS home dirs with ~/ while still hard-rejecting secrets and PHI', () => {
  assert.equal(
    redactHomePaths('store=/Users/alice/data/store.json cache=/home/bob/.cache win=C:\\Users\\carol\\store.json', {
      homeDir: '/Users/alice',
    }),
    'store=~/data/store.json cache=~/.cache win=~/store.json',
  );

  const autoDiag = buildRedactedDiagnostics({
    version: '0.1.6',
    platform: 'darwin',
    arch: 'arm64',
    osRelease: '25.0.0',
    nodeVersion: 'v22.0.0',
    homeDir: '/Users/alice',
    doctorSummary: 'store: /Users/alice/Library/Application Support/mychart-cli/store.json',
  });
  assert.match(autoDiag, /~\/Library\/Application Support\/mychart-cli\/store\.json/);
  assert.doesNotMatch(autoDiag, /\/Users\/alice/);

  const parsed = parseIssueReportInput(
    {
      category: 'bug',
      title: 'Diagnostics path redaction check',
      description: 'Valid description verifying home dir replacement inside redactedDiagnostics.',
      redactedDiagnostics: 'os: darwin/arm64\nstore: /Users/alice/data/store.json\nwin: C:\\Users\\carol\\store.json',
    },
    { homeDir: '/Users/alice' },
  );
  assert.match(parsed.redactedDiagnostics, /store: ~\/data\/store\.json/);
  assert.match(parsed.redactedDiagnostics, /win: ~\/store\.json/);
  assert.doesNotMatch(parsed.redactedDiagnostics, /alice|carol/i);

  assert.throws(
    () => parseIssueReportInput({
      category: 'bug',
      title: 'Diagnostics secret leak must still reject',
      description: 'Valid description while diagnostics contain a leaked token.',
      redactedDiagnostics: 'doctor ok; token ghp_1234567890abcdefghij1234567890abcdef',
    }),
    (err) => err instanceof IssueValidationError && err.field === 'redactedDiagnostics' && err.reason === 'sensitive_data',
  );

  assert.throws(
    () => parseIssueReportInput({
      category: 'bug',
      title: 'Diagnostics PHI leak must still reject',
      description: 'Valid description while diagnostics contain a patient MRN.',
      redactedDiagnostics: 'doctor ok; MRN: 1234567',
    }),
    (err) => err instanceof IssueValidationError && err.field === 'redactedDiagnostics' && err.reason === 'phi_detected',
  );
});

test('two-step confirmation handles draft_ready, URL 6000-char capping, mocked gh auth submit, label fallback, and gh_unavailable', async () => {
  const ghCalls = [];
  const authedExec = async (cmd, args) => {
    ghCalls.push([cmd, ...args]);
    if (args[0] === 'auth') return { stdout: 'Logged in to github.com', stderr: '' };
    if (args[0] === 'issue') {
      return { stdout: 'https://github.com/lifan-builds/foliofen-cli/issues/99\n', stderr: '' };
    }
    throw new Error(`Unexpected gh invocation: ${args.join(' ')}`);
  };

  // Step 1: confirmedByUser defaults to false -> draft_ready, never calls gh issue create
  const draftRes = await reportIssue(
    {
      category: 'wrong_behavior',
      title: 'get_lab_trends marks stable series as rising',
      description: 'With two identical synthetic values on consecutive days, trend arrow should be stable.',
      toolName: 'get_lab_trends',
    },
    { execFileImpl: authedExec, homeDir: '/Users/alice' },
  );
  assert.equal(draftRes.status, 'draft_ready');
  assert.equal(draftRes.confirmedByUser, false);
  assert.equal(draftRes.canSubmitViaGh, true);
  assert.equal(draftRes.urlTruncated, false);
  assert.ok(draftRes.githubIssueUrl.startsWith(`${GITHUB_ISSUE_NEW_URL}?title=`));
  assert.ok(draftRes.githubIssueUrl.endsWith('&labels=agent-report,wrong_behavior'));
  assert.equal(ghCalls.length, 1);
  assert.deepEqual(ghCalls[0], ['gh', 'auth', 'status']);

  // Step 2a: confirmedByUser=true with authenticated gh -> submits via gh issue create
  ghCalls.length = 0;
  const submittedRes = await reportIssue(
    {
      category: 'wrong_behavior',
      title: 'get_lab_trends marks stable series as rising',
      description: 'With two identical synthetic values on consecutive days, trend arrow should be stable.',
      toolName: 'get_lab_trends',
      confirmedByUser: true,
    },
    { execFileImpl: authedExec, homeDir: '/Users/alice' },
  );
  assert.equal(submittedRes.status, 'submitted');
  assert.equal(submittedRes.confirmedByUser, true);
  assert.equal(submittedRes.issueUrl, 'https://github.com/lifan-builds/foliofen-cli/issues/99');
  assert.equal(submittedRes.issueNumber, 99);
  assert.equal(submittedRes.labelsApplied, true);
  assert.equal(submittedRes.canSubmitViaGh, true);
  assert.equal(ghCalls.length, 2);
  assert.ok(ghCalls[1].includes('--repo'));
  assert.ok(ghCalls[1].includes('lifan-builds/foliofen-cli'));

  // Step 2b: authenticated gh where custom label is missing on repo -> retries once without --label
  const labelFallbackCalls = [];
  const labelMissingExec = async (cmd, args) => {
    labelFallbackCalls.push([cmd, ...args]);
    if (args[0] === 'auth') return { stdout: 'Logged in', stderr: '' };
    if (args.includes('--label')) {
      const err = new Error("could not add label: 'agent-report' not found");
      err.stderr = "'agent-report' not found";
      throw err;
    }
    return { stdout: 'https://github.com/lifan-builds/foliofen-cli/issues/100\n', stderr: '' };
  };
  const fallbackSubmitted = await reportIssue(
    {
      category: 'docs',
      title: 'Clarify demo flag behavior in README',
      description: 'Document that --demo never touches disk or network during verification.',
      confirmedByUser: true,
    },
    { execFileImpl: labelMissingExec },
  );
  assert.equal(fallbackSubmitted.status, 'submitted');
  assert.equal(fallbackSubmitted.issueNumber, 100);
  assert.equal(fallbackSubmitted.labelsApplied, false);
  assert.equal(labelFallbackCalls.length, 3);

  // Step 2c: confirmedByUser=true when gh is unauthenticated -> returns githubIssueUrl cleanly with explicit status
  const unauthedExec = async (_cmd, args) => {
    if (args[0] === 'auth') {
      const err = new Error('not logged into any GitHub hosts');
      err.code = 1;
      throw err;
    }
    throw new Error('gh issue create must not be called when unauthenticated');
  };
  const unauthRes = await reportIssue(
    {
      category: 'missing_feature',
      title: 'Add JSON output option to demo command',
      description: 'Allow foliofen-cli demo --json for deterministic smoke checks.',
      confirmedByUser: true,
    },
    { execFileImpl: unauthedExec },
  );
  assert.equal(unauthRes.status, 'gh_unavailable');
  assert.equal(unauthRes.confirmedByUser, true);
  assert.equal(unauthRes.canSubmitViaGh, false);
  assert.match(unauthRes.reason, /not authenticated/i);
  assert.ok(unauthRes.githubIssueUrl.startsWith(`${GITHUB_ISSUE_NEW_URL}?`));

  // Step 2d: gh binary missing (ENOENT) -> gh_unavailable
  const missingGhExec = async () => {
    const err = new Error('spawn gh ENOENT');
    err.code = 'ENOENT';
    throw err;
  };
  const missingRes = await reportIssue(
    {
      category: 'other',
      title: 'Verify missing gh binary fallback',
      description: 'When gh is not installed, return githubIssueUrl cleanly.',
      confirmedByUser: true,
    },
    { execFileImpl: missingGhExec },
  );
  assert.equal(missingRes.status, 'gh_unavailable');
  assert.match(missingRes.reason, /not installed/i);

  // Step 2e: gh issue create runtime error fails loudly (no silent fallback)
  const failingSubmitExec = async (_cmd, args) => {
    if (args[0] === 'auth') return { stdout: 'Logged in', stderr: '' };
    throw new Error('HTTP 502 Bad Gateway from GitHub API');
  };
  await assert.rejects(
    () => reportIssue(
      {
        category: 'bug',
        title: 'Fail-fast gh submission error test',
        description: 'Runtime gh issue create failures must propagate loudly rather than mask as success.',
        confirmedByUser: true,
      },
      { execFileImpl: failingSubmitExec },
    ),
    /HTTP 502 Bad Gateway/,
  );

  // URL capping (~6000 chars) + surrogate-pair safety + markdownFallback
  const longBody = `${'Long synthetic description with emoji 🧪 and spaces! '.repeat(120)}`;
  const capped = buildGithubIssueUrl({
    title: 'Long body URL cap test',
    bodyMarkdown: longBody,
    category: 'bug',
  });
  assert.equal(capped.urlTruncated, true);
  assert.ok(capped.githubIssueUrl.length <= MAX_GITHUB_ISSUE_URL_LENGTH);
  assert.equal(capped.markdownFallback, longBody);
  assert.ok(capped.githubIssueUrl.endsWith('&labels=agent-report,bug'));
});

test('MCP server registers report_issue as the 8th tool with required annotations and enforces two-step & PHI guards', async () => {
  assert.equal(MCP_TOOLS.length, 8);
  assert.equal(MCP_TOOLS[7].name, 'report_issue');
  assert.deepEqual(MCP_TOOLS[7].annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  });

  const server = createFoliofenMcpServer({
    demo: true,
    issueOptions: {
      homeDir: '/Users/alice',
      execFileImpl: async (_cmd, args) => {
        if (args[0] === 'auth') return { stdout: 'ok', stderr: '' };
        return { stdout: 'https://github.com/lifan-builds/foliofen-cli/issues/123\n', stderr: '' };
      },
    },
  });

  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });

  const listRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  });
  assert.equal(listRes.result.tools.length, 8);
  const reportTool = listRes.result.tools[7];
  assert.equal(reportTool.name, 'report_issue');
  assert.deepEqual(reportTool.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  });

  const draftCall = await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'report_issue',
      arguments: {
        category: 'bug',
        title: 'MCP report_issue draft verification',
        description: 'Synthetic test confirming draft_ready status with confirmedByUser omitted.',
        toolName: 'list_visits',
      },
    },
  });
  assert.equal(draftCall.result.isError, false);
  assert.equal(draftCall.result.structuredContent.status, 'draft_ready');
  assert.equal(draftCall.result.structuredContent.confirmedByUser, false);
  assert.equal(draftCall.result.structuredContent.canSubmitViaGh, true);

  const confirmCall = await server.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'report_issue',
      arguments: {
        category: 'bug',
        title: 'MCP report_issue confirm verification',
        description: 'Synthetic test confirming gh issue submission after user confirmation.',
        confirmedByUser: true,
      },
    },
  });
  assert.equal(confirmCall.result.isError, false);
  assert.equal(confirmCall.result.structuredContent.status, 'submitted');
  assert.equal(confirmCall.result.structuredContent.issueNumber, 123);

  const phiCall = await server.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'report_issue',
      arguments: {
        category: 'bug',
        title: 'Leaked MRN test',
        description: 'Sync failed for MRN: 8842109 during visit extraction.',
      },
    },
  });
  assert.equal(phiCall.result.isError, true);
  const parsedErr = JSON.parse(phiCall.result.content[0].text);
  assert.equal(parsedErr.error.code, 'VALIDATION_ERROR');
  assert.equal(parsedErr.error.reason, 'phi_detected');
});

test('CLI report-issue --json supports draft, confirmed submit, unauth fallback, and structured PHI error exit', async () => {
  // 1. Subprocess draft_ready --json (zero gh issue create)
  const draftSub = spawnSync(
    process.execPath,
    [
      CLI_PATH,
      'report-issue',
      '--category',
      'compatibility',
      '--title',
      'CLI report-issue synthetic draft',
      '--description',
      'Synthetic CLI parity check ensuring report-issue --json returns draft_ready.',
      '--tool-name',
      'brief',
      '--json',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.equal(draftSub.status, 0, draftSub.stderr);
  assert.equal(draftSub.stderr, '');
  const draftJson = JSON.parse(draftSub.stdout);
  assert.equal(draftJson.status, 'draft_ready');
  assert.equal(draftJson.confirmedByUser, false);
  assert.equal(draftJson.draft.toolName, 'brief');
  assert.equal(draftJson.draft.version, PACKAGE_VERSION);
  assert.ok(draftJson.githubIssueUrl.includes('labels=agent-report,compatibility'));

  // 2. Subprocess PHI rejection exits 1 with structured JSON error on stderr
  const phiSub = spawnSync(
    process.execPath,
    [
      CLI_PATH,
      'report-issue',
      '--category',
      'bug',
      '--title',
      'PHI rejection via CLI',
      '--description',
      'Chief Complaint: chest pain for two days; Assessment and Plan: monitor.',
      '--json',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.equal(phiSub.status, 1);
  assert.equal(phiSub.stdout, '');
  const phiErr = JSON.parse(phiSub.stderr);
  assert.equal(phiErr.error.code, 'VALIDATION_ERROR');
  assert.equal(phiErr.error.reason, 'phi_detected');

  // 3. In-process CLI --confirm --json with mocked authenticated gh
  let captured = '';
  const origLog = console.log;
  console.log = (chunk) => {
    captured += `${chunk}\n`;
  };
  try {
    await runCliMain(
      [
        'report-issue',
        '--category',
        'bug',
        '--title',
        'CLI confirmed submit check',
        '--description',
        'Synthetic CLI submission check with mocked gh CLI authentication.',
        '--confirm',
        '--json',
      ],
      {
        issueOptions: {
          execFileImpl: async (_cmd, args) => {
            if (args[0] === 'auth') return { stdout: 'ok', stderr: '' };
            return { stdout: 'https://github.com/lifan-builds/foliofen-cli/issues/77\n', stderr: '' };
          },
        },
      },
    );
  } finally {
    console.log = origLog;
  }
  const submitted = JSON.parse(captured);
  assert.equal(submitted.status, 'submitted');
  assert.equal(submitted.issueNumber, 77);
  assert.equal(submitted.issueUrl, 'https://github.com/lifan-builds/foliofen-cli/issues/77');
});
