// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
).version;

export const ISSUE_REPORT_REPO = 'lifan-builds/foliofen-cli';
export const GITHUB_ISSUE_NEW_URL = 'https://github.com/lifan-builds/foliofen-cli/issues/new';
export const MAX_ISSUE_PAYLOAD_BYTES = 16 * 1024;
export const MAX_GITHUB_ISSUE_URL_LENGTH = 6000;

export const ISSUE_REPORT_CATEGORIES = [
  'bug',
  'wrong_behavior',
  'missing_feature',
  'compatibility',
  'docs',
  'other',
];

export const ISSUE_REPORT_LIMITS = {
  payloadMaxBytes: MAX_ISSUE_PAYLOAD_BYTES,
  titleMin: 3,
  titleMax: 160,
  descriptionMin: 10,
  descriptionMax: 4000,
  toolNameMax: 80,
  versionMax: 40,
  redactedDiagnosticsMax: 2000,
};

const ALLOWED_INPUT_KEYS = new Set([
  'category',
  'title',
  'description',
  'toolName',
  'version',
  'redactedDiagnostics',
  'confirmedByUser',
]);

const SINGLE_LINE_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const MULTILINE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const DATE_FRAGMENT =
  '(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}[-/]\\d{1,2}[-/]\\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{1,2},?\\s+\\d{4})';

const DOB_WITH_DATE_RE = new RegExp(
  `\\b(?:DOB|D\\.O\\.B\\.|Date\\s+of\\s+Birth|Birth\\s*Date|Birthdate)\\s*(?:[:#=-]|\\bis\\b)?\\s*${DATE_FRAGMENT}\\b`,
  'i',
);

const BORN_WITH_IDENTIFIER_RE = new RegExp(
  `(?:\\b(?:patient|name|chart|account|member|subscriber|mrn|id)\\b[\\s\\S]{0,80}\\bborn\\s+(?:on\\s+)?${DATE_FRAGMENT}\\b|\\bborn\\s+(?:on\\s+)?${DATE_FRAGMENT}\\b[\\s\\S]{0,80}\\b(?:patient|name|chart|account|member|subscriber|mrn|id)\\b)`,
  'i',
);

const PATIENT_NAME_AND_DATE_RE = new RegExp(
  `\\b[Pp]atient(?:\\s+[Nn]ame)?\\s*:\\s*(?!Synthetic\\s+Demo\\s+Patient\\b|Demo\\s+(?:Patient|Child)\\b)[A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,2}[\\s\\S]{0,120}\\b${DATE_FRAGMENT}\\b`,
);

const SENSITIVE_PATTERNS = [
  {
    category: 'secret_or_pii',
    label: 'private key material',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  },
  {
    category: 'secret_or_pii',
    label: 'credentialed database or service URI',
    pattern: /(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|https?):\/\/[^\s/:@]+:[^\s/@]+@/i,
  },
  {
    category: 'secret_or_pii',
    label: 'Bearer authorization header or token',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/i,
  },
  {
    category: 'secret_or_pii',
    label: 'HTTP Cookie header',
    pattern: /\b(?:Set-)?Cookie\s*:\s*[^\r\n;]{2,}=[^\r\n]+/i,
  },
  {
    category: 'secret_or_pii',
    label: 'Authorization credential header',
    pattern: /\bAuthorization\s*:\s*(?:Basic|Token|Digest|ApiKey)\s+[A-Za-z0-9._~+/-]{8,}=*/i,
  },
  {
    category: 'secret_or_pii',
    label: 'API key or personal access token',
    pattern:
      /\b(?:sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/,
  },
  {
    category: 'secret_or_pii',
    label: 'JWT token',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.(?:eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?|[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/,
  },
  {
    category: 'secret_or_pii',
    label: 'Social Security Number',
    pattern: /(?:\b\d{3}-\d{2}-\d{4}\b|\bSSN\s*(?:[:#=-]|\bis\b)\s*\d{3}[-\s]?\d{2}[-\s]?\d{4}\b)/i,
  },
  {
    category: 'secret_or_pii',
    label: 'email address',
    pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  },
  {
    category: 'secret_or_pii',
    label: 'raw home directory path',
    pattern: /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9._-]+)/i,
  },
];

const PHI_PATTERNS = [
  {
    category: 'phi',
    label: 'Medical Record Number (MRN)',
    pattern:
      /\b(?:MRN|Medical\s+Record(?:\s+Number|\s+No\.?|\s*#)?)\s*(?:[:#=-]|\bis\b)?\s*(?=[A-Z0-9-]*\d)[A-Z0-9-]{4,20}\b/i,
  },
  {
    category: 'phi',
    label: 'date of birth (DOB) with identifier',
    pattern: DOB_WITH_DATE_RE,
  },
  {
    category: 'phi',
    label: 'date of birth (DOB) with identifier',
    pattern: BORN_WITH_IDENTIFIER_RE,
  },
  {
    category: 'phi',
    label: 'date of birth (DOB) with identifier',
    pattern: PATIENT_NAME_AND_DATE_RE,
  },
  {
    category: 'phi',
    label: 'clinical note excerpt',
    pattern:
      /\b(?:Chief\s+Complaint|History\s+of\s+Present\s+Illness|HPI|Assessment\s*(?:and|&)\s*Plan|Physical\s+Exam(?:ination)?|Review\s+of\s+Systems|Past\s+Medical\s+History|Discharge\s+Summary|Operative\s+Note|Progress\s+Note|Subjective|Objective)\s*:\s*\S.{8,}/i,
  },
  {
    category: 'phi',
    label: 'clinical note excerpt',
    pattern:
      /\b\d{1,3}\s*(?:y\.?o\.?|year[- ]old)\s+(?:male|female|man|woman|boy|girl|patient|infant|child)\b/i,
  },
  {
    category: 'phi',
    label: 'clinical note excerpt',
    pattern: /\b(?:Electronically\s+signed|Cosigned|Authenticated)\s+by\s+[A-Z][A-Za-z.' -]{2,}/i,
  },
  {
    category: 'phi',
    label: 'clinical note excerpt',
    pattern: /\bYour\s+value\s+is\s+\d+(?:\.\d+)?\s*[A-Za-z/%µμ]/i,
  },
  {
    category: 'phi',
    label: 'patient portal ID',
    pattern:
      /\b(?:patient\s+portal\s+id|portal[_ -]?id|patient[_ -]?id|encounter[_ -]?id|visit[_ -]?id|chart[_ -]?id|member[_ -]?id|subscriber[_ -]?id|mychart[_ -]?id|eorderid|ordid|patid|eptid|csn)\s*(?:[:=#]|#|\bis\b)\s*(?=[A-Za-z0-9._-]*\d)[A-Za-z0-9._-]{3,40}\b/i,
  },
  {
    category: 'phi',
    label: 'patient portal ID',
    pattern: /[?&](?:csn|eorderid|ordid|patid|eptid|wpid|dat|visitid|encid|documentid)=[A-Za-z0-9._%-]{2,}/i,
  },
  {
    category: 'phi',
    label: 'patient portal ID',
    pattern:
      /https?:\/\/(?!(?:www\.)?(?:github\.com|(?:mychart\.)?example\.(?:org|com|net|test))\b)[A-Za-z0-9.-]*mychart[A-Za-z0-9.-]*(?:\/[^\s)]*)?/i,
  },
];

const CARD_OR_ACCOUNT_SEQUENCE_RE = /(?<![A-Za-z0-9])(?:\d[ -]?){13,19}(?![A-Za-z0-9])/g;
const US_PHONE_RE = /(?<![A-Za-z0-9.-])(?:\+1[-.\s]?)?(?:\(\d{3}\)[-.\s]?|\d{3}[-.\s])\d{3}[-.\s]\d{4}(?![A-Za-z0-9])/;
const INTL_PHONE_RE = /(?<![A-Za-z0-9.-])\+[1-9]\d{0,2}[-.\s]?(?:\(?\d{2,4}\)?[-.\s]?){2,4}\d{2,4}(?![A-Za-z0-9])/g;
const GENERIC_HOME_PATH_RE =
  /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9._-]+)(?:[\\/])?/gi;

export class IssueValidationError extends Error {
  constructor(message, { field = 'payload', reason = 'invalid_schema', detected = null } = {}) {
    super(message);
    this.name = 'IssueValidationError';
    this.code = 'VALIDATION_ERROR';
    this.field = field;
    this.reason = reason;
    this.detected = detected;
  }

  toPayload() {
    return {
      code: this.code,
      field: this.field,
      reason: this.reason,
      ...(this.detected ? { detected: this.detected } : {}),
      message: this.message,
    };
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactHomePaths(text, { homeDir = os.homedir() } = {}) {
  let out = String(text ?? '');
  if (typeof homeDir === 'string' && homeDir.length > 1) {
    const normalizedHome = homeDir.replace(/[\\/]+$/, '');
    if (normalizedHome.length > 1) {
      const homeRe = new RegExp(`${escapeRegExp(normalizedHome)}(?:[\\\\/])?`, 'gi');
      out = out.replace(homeRe, '~/');
    }
  }
  return out.replace(GENERIC_HOME_PATH_RE, '~/');
}

export function buildRedactedDiagnostics({
  version = PACKAGE_VERSION,
  platform = process.platform,
  arch = process.arch,
  osRelease = os.release(),
  nodeVersion = process.version,
  homeDir = os.homedir(),
  doctorSummary = '',
} = {}) {
  const lines = [
    `package: @lifan-builds/foliofen-cli@${version}`,
    `node: ${nodeVersion}`,
    `os: ${platform}/${arch} (${osRelease})`,
  ];
  const extra = String(doctorSummary || '').trim();
  if (extra) {
    lines.push(extra);
  }
  const redacted = redactHomePaths(lines.join('\n'), { homeDir });
  return redacted.slice(0, ISSUE_REPORT_LIMITS.redactedDiagnosticsMax);
}

/**
 * Single boundary detector for secrets, PII, raw home paths, and clinical PHI.
 * Returns null if clean, or `{ category, label }` on first match.
 */
export function detectSensitiveOrPhi(text) {
  const value = String(text ?? '');

  for (const rule of SENSITIVE_PATTERNS) {
    if (rule.pattern.test(value)) {
      return { category: rule.category, label: rule.label };
    }
  }

  CARD_OR_ACCOUNT_SEQUENCE_RE.lastIndex = 0;
  let cardMatch;
  while ((cardMatch = CARD_OR_ACCOUNT_SEQUENCE_RE.exec(value)) !== null) {
    const digits = cardMatch[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19) {
      return { category: 'secret_or_pii', label: '13-19 digit card or account number' };
    }
  }

  if (US_PHONE_RE.test(value)) {
    return { category: 'secret_or_pii', label: 'phone number' };
  }

  INTL_PHONE_RE.lastIndex = 0;
  let phoneMatch;
  while ((phoneMatch = INTL_PHONE_RE.exec(value)) !== null) {
    const digits = phoneMatch[0].replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) {
      return { category: 'secret_or_pii', label: 'phone number' };
    }
  }

  for (const rule of PHI_PATTERNS) {
    if (rule.pattern.test(value)) {
      return { category: rule.category, label: rule.label };
    }
  }

  return null;
}

function assertCleanField(field, value) {
  const match = detectSensitiveOrPhi(value);
  if (!match) return;
  const reason = match.category === 'phi' ? 'phi_detected' : 'sensitive_data';
  throw new IssueValidationError(
    `Field "${field}" appears to contain ${match.label}. Remove all PHI, secrets, PII, and raw home paths before submitting.`,
    { field, reason, detected: match.label },
  );
}

/**
 * Validates, normalizes, and boundary-checks an issue report payload once at the entry boundary.
 */
export function parseIssueReportInput(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new IssueValidationError('Issue report payload must be a JSON object.', {
      field: 'payload',
      reason: 'invalid_schema',
    });
  }

  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, 'utf8') > ISSUE_REPORT_LIMITS.payloadMaxBytes) {
    throw new IssueValidationError(
      `Issue report payload exceeds the ${ISSUE_REPORT_LIMITS.payloadMaxBytes}-byte (16 KiB) limit.`,
      { field: 'payload', reason: 'payload_too_large' },
    );
  }

  const unexpected = Object.keys(raw).filter((key) => !ALLOWED_INPUT_KEYS.has(key));
  if (unexpected.length > 0) {
    throw new IssueValidationError(
      `Unexpected field(s) in issue report: ${unexpected.join(', ')}.`,
      { field: unexpected[0], reason: 'invalid_schema' },
    );
  }

  const { category } = raw;
  if (typeof category !== 'string' || !ISSUE_REPORT_CATEGORIES.includes(category)) {
    throw new IssueValidationError(
      `category must be one of: ${ISSUE_REPORT_CATEGORIES.join(', ')}.`,
      { field: 'category', reason: 'invalid_schema' },
    );
  }

  if (typeof raw.title !== 'string') {
    throw new IssueValidationError('title must be a string.', {
      field: 'title',
      reason: 'invalid_schema',
    });
  }
  const title = raw.title.trim();
  if (title.length < ISSUE_REPORT_LIMITS.titleMin || title.length > ISSUE_REPORT_LIMITS.titleMax) {
    throw new IssueValidationError(
      `title must be between ${ISSUE_REPORT_LIMITS.titleMin} and ${ISSUE_REPORT_LIMITS.titleMax} characters.`,
      { field: 'title', reason: 'invalid_schema' },
    );
  }
  if (SINGLE_LINE_CONTROL_RE.test(title)) {
    throw new IssueValidationError('title must be a single line without control characters.', {
      field: 'title',
      reason: 'invalid_schema',
    });
  }

  if (typeof raw.description !== 'string') {
    throw new IssueValidationError('description must be a string.', {
      field: 'description',
      reason: 'invalid_schema',
    });
  }
  const description = raw.description.trim();
  if (
    description.length < ISSUE_REPORT_LIMITS.descriptionMin
    || description.length > ISSUE_REPORT_LIMITS.descriptionMax
  ) {
    throw new IssueValidationError(
      `description must be between ${ISSUE_REPORT_LIMITS.descriptionMin} and ${ISSUE_REPORT_LIMITS.descriptionMax} characters.`,
      { field: 'description', reason: 'invalid_schema' },
    );
  }
  if (MULTILINE_CONTROL_RE.test(description)) {
    throw new IssueValidationError('description contains invalid control characters.', {
      field: 'description',
      reason: 'invalid_schema',
    });
  }

  let toolName;
  if (raw.toolName !== undefined) {
    if (typeof raw.toolName !== 'string') {
      throw new IssueValidationError('toolName must be a string.', {
        field: 'toolName',
        reason: 'invalid_schema',
      });
    }
    const trimmed = raw.toolName.trim();
    if (!trimmed || trimmed.length > ISSUE_REPORT_LIMITS.toolNameMax) {
      throw new IssueValidationError(
        `toolName must be 1-${ISSUE_REPORT_LIMITS.toolNameMax} characters when provided.`,
        { field: 'toolName', reason: 'invalid_schema' },
      );
    }
    if (SINGLE_LINE_CONTROL_RE.test(trimmed)) {
      throw new IssueValidationError('toolName must be a single line without control characters.', {
        field: 'toolName',
        reason: 'invalid_schema',
      });
    }
    toolName = trimmed;
  }

  let version;
  if (raw.version === undefined) {
    version = String(options.packageVersion || PACKAGE_VERSION).trim();
  } else {
    if (typeof raw.version !== 'string') {
      throw new IssueValidationError('version must be a string.', {
        field: 'version',
        reason: 'invalid_schema',
      });
    }
    const trimmed = raw.version.trim();
    if (!trimmed || trimmed.length > ISSUE_REPORT_LIMITS.versionMax) {
      throw new IssueValidationError(
        `version must be 1-${ISSUE_REPORT_LIMITS.versionMax} characters when provided.`,
        { field: 'version', reason: 'invalid_schema' },
      );
    }
    if (SINGLE_LINE_CONTROL_RE.test(trimmed)) {
      throw new IssueValidationError('version must be a single line without control characters.', {
        field: 'version',
        reason: 'invalid_schema',
      });
    }
    version = trimmed;
  }

  let confirmedByUser = false;
  if (raw.confirmedByUser !== undefined) {
    if (typeof raw.confirmedByUser !== 'boolean') {
      throw new IssueValidationError('confirmedByUser must be a boolean.', {
        field: 'confirmedByUser',
        reason: 'invalid_schema',
      });
    }
    confirmedByUser = raw.confirmedByUser;
  }

  let redactedDiagnostics;
  if (raw.redactedDiagnostics === undefined) {
    redactedDiagnostics = buildRedactedDiagnostics({
      version,
      platform: options.platform,
      arch: options.arch,
      osRelease: options.osRelease,
      nodeVersion: options.nodeVersion,
      homeDir: options.homeDir,
    });
  } else {
    if (typeof raw.redactedDiagnostics !== 'string') {
      throw new IssueValidationError('redactedDiagnostics must be a string.', {
        field: 'redactedDiagnostics',
        reason: 'invalid_schema',
      });
    }
    const trimmed = raw.redactedDiagnostics.trim();
    if (!trimmed) {
      throw new IssueValidationError(
        `redactedDiagnostics must be 1-${ISSUE_REPORT_LIMITS.redactedDiagnosticsMax} characters when provided.`,
        { field: 'redactedDiagnostics', reason: 'invalid_schema' },
      );
    }
    if (MULTILINE_CONTROL_RE.test(trimmed)) {
      throw new IssueValidationError('redactedDiagnostics contains invalid control characters.', {
        field: 'redactedDiagnostics',
        reason: 'invalid_schema',
      });
    }
    if (trimmed.length > ISSUE_REPORT_LIMITS.redactedDiagnosticsMax) {
      throw new IssueValidationError(
        `redactedDiagnostics must be at most ${ISSUE_REPORT_LIMITS.redactedDiagnosticsMax} characters.`,
        { field: 'redactedDiagnostics', reason: 'invalid_schema' },
      );
    }
    const sanitized = redactHomePaths(trimmed, { homeDir: options.homeDir });
    if (sanitized.length > ISSUE_REPORT_LIMITS.redactedDiagnosticsMax) {
      throw new IssueValidationError(
        `redactedDiagnostics must be at most ${ISSUE_REPORT_LIMITS.redactedDiagnosticsMax} characters.`,
        { field: 'redactedDiagnostics', reason: 'invalid_schema' },
      );
    }
    redactedDiagnostics = sanitized;
  }

  assertCleanField('title', title);
  assertCleanField('description', description);
  if (toolName !== undefined) assertCleanField('toolName', toolName);
  assertCleanField('version', version);
  assertCleanField('redactedDiagnostics', redactedDiagnostics);

  return {
    category,
    title,
    description,
    ...(toolName !== undefined ? { toolName } : {}),
    version,
    redactedDiagnostics,
    confirmedByUser,
  };
}

export function formatIssueBodyMarkdown(validated) {
  const metaLines = [
    `**Category:** \`${validated.category}\``,
    ...(validated.toolName ? [`**Tool:** \`${validated.toolName}\``] : []),
    `**Version:** \`${validated.version}\``,
  ];
  return [
    metaLines.join('\n'),
    '',
    '## Description',
    '',
    validated.description,
    '',
    '## Redacted Diagnostics',
    '',
    '```text',
    validated.redactedDiagnostics,
    '```',
    '',
    '---',
    '*Prepared locally via `foliofen-cli report-issue` (zero cloud phone-home; verified free of PHI, secrets, and PII).*',
  ].join('\n');
}

export function buildGithubIssueUrl({
  title,
  bodyMarkdown,
  category,
  maxUrlLength = MAX_GITHUB_ISSUE_URL_LENGTH,
}) {
  const head = `${GITHUB_ISSUE_NEW_URL}?title=${encodeURIComponent(title)}&body=`;
  const tail = `&labels=agent-report,${category}`;
  const encodedBody = encodeURIComponent(bodyMarkdown);
  const fullUrl = `${head}${encodedBody}${tail}`;

  if (fullUrl.length <= maxUrlLength) {
    return {
      githubIssueUrl: fullUrl,
      urlTruncated: false,
    };
  }

  const truncationNote = '\n\n[Truncated for URL length — copy full Markdown from draft.bodyMarkdown]';
  const encodedNote = encodeURIComponent(truncationNote);
  const budget = Math.max(0, maxUrlLength - head.length - tail.length - encodedNote.length);

  const codePoints = Array.from(bodyMarkdown);
  let low = 0;
  let high = codePoints.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = codePoints.slice(0, mid).join('');
    if (encodeURIComponent(candidate).length <= budget) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  const truncatedSlice = codePoints.slice(0, low).join('');
  const cappedUrl = `${head}${encodeURIComponent(truncatedSlice)}${encodedNote}${tail}`;
  return {
    githubIssueUrl: cappedUrl,
    urlTruncated: true,
    markdownFallback: bodyMarkdown,
  };
}

export async function checkGhAuth({ execFileImpl = execFileAsync, env = process.env } = {}) {
  try {
    await execFileImpl('gh', ['auth', 'status'], {
      timeout: 5000,
      env: { ...env, GH_PROMPT_DISABLED: '1' },
    });
    return { available: true, authenticated: true, reason: '' };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { available: false, authenticated: false, reason: 'gh CLI is not installed' };
    }
    return { available: true, authenticated: false, reason: 'gh CLI is not authenticated' };
  }
}

async function createGithubIssueViaGh(draft, { execFileImpl = execFileAsync, env = process.env } = {}) {
  const runOptions = {
    timeout: 15000,
    env: { ...env, GH_PROMPT_DISABLED: '1' },
  };
  const baseArgs = [
    'issue',
    'create',
    '--repo',
    ISSUE_REPORT_REPO,
    '--title',
    draft.title,
    '--body',
    draft.bodyMarkdown,
  ];
  const labeledArgs = [
    ...baseArgs,
    '--label',
    'agent-report',
    '--label',
    draft.category,
  ];

  let stdout;
  let labelsApplied = true;
  try {
    ({ stdout } = await execFileImpl('gh', labeledArgs, runOptions));
  } catch (error) {
    const detail = `${error?.stderr || ''}\n${error?.message || ''}`;
    if (/'[^']+'\s+not found|could not add label/i.test(detail)) {
      labelsApplied = false;
      ({ stdout } = await execFileImpl('gh', baseArgs, runOptions));
    } else {
      throw error;
    }
  }

  const text = String(stdout || '').trim();
  const match = text.match(/https:\/\/github\.com\/[^\s]+\/issues\/(\d+)/);
  if (!match) {
    throw new Error(`gh issue create did not return a GitHub issue URL: ${text || '(empty output)'}`);
  }
  return {
    issueUrl: match[0],
    issueNumber: Number(match[1]),
    labelsApplied,
  };
}

export async function reportIssue(rawInput, options = {}) {
  const validated = parseIssueReportInput(rawInput, options);
  const bodyMarkdown = formatIssueBodyMarkdown(validated);
  const labels = ['agent-report', validated.category];
  const draft = {
    repository: ISSUE_REPORT_REPO,
    category: validated.category,
    labels,
    title: validated.title,
    description: validated.description,
    ...(validated.toolName ? { toolName: validated.toolName } : {}),
    version: validated.version,
    redactedDiagnostics: validated.redactedDiagnostics,
    bodyMarkdown,
  };
  const { githubIssueUrl, urlTruncated, markdownFallback } = buildGithubIssueUrl({
    title: validated.title,
    bodyMarkdown,
    category: validated.category,
    maxUrlLength: options.maxUrlLength,
  });

  const ghAuth = await checkGhAuth({
    execFileImpl: options.execFileImpl,
    env: options.env,
  });

  if (!validated.confirmedByUser) {
    return {
      status: 'draft_ready',
      confirmedByUser: false,
      draft,
      githubIssueUrl,
      urlTruncated,
      ...(markdownFallback ? { markdownFallback } : {}),
      canSubmitViaGh: ghAuth.authenticated,
      nextStep:
        'Review the draft with the user and confirm it contains zero PHI, secrets, or PII, then re-run with confirmedByUser=true (or open githubIssueUrl in a browser).',
    };
  }

  if (!ghAuth.authenticated) {
    return {
      status: 'gh_unavailable',
      confirmedByUser: true,
      reason: ghAuth.reason,
      draft,
      githubIssueUrl,
      urlTruncated,
      ...(markdownFallback ? { markdownFallback } : {}),
      canSubmitViaGh: false,
      nextStep:
        'Open githubIssueUrl in your browser to create the issue manually, or authenticate with "gh auth login" and retry.',
    };
  }

  const created = await createGithubIssueViaGh(draft, {
    execFileImpl: options.execFileImpl,
    env: options.env,
  });

  return {
    status: 'submitted',
    confirmedByUser: true,
    issueUrl: created.issueUrl,
    issueNumber: created.issueNumber,
    labelsApplied: created.labelsApplied,
    draft,
    githubIssueUrl,
    urlTruncated,
    ...(markdownFallback ? { markdownFallback } : {}),
    canSubmitViaGh: true,
  };
}
