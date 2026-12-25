// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import { readFileSync } from 'node:fs';

import {
  buildClinicalBrief,
  CLINICAL_BRIEF_ATTRIBUTION,
  extractLabTrends,
  extractMedicationsSummary,
  extractVisitsDigest,
  formatClinicalBriefMarkdown,
  formatLabTrendsMarkdownTable,
} from './clinical-brief.js';
import { normalizeClinicalDateForRange } from './clinical-dates.js';
import {
  ISSUE_REPORT_CATEGORIES,
  IssueValidationError,
  reportIssue,
} from './issue-report.js';
import {
  jsonRpcError,
  jsonRpcResult,
  runStdioJsonRpcTransport,
} from './mcp-stdio.js';
import { DEFAULT_STORE_PATH } from './paths.js';
import {
  getRecordDisplayText,
  summarizeRecordDisplayQuality,
} from './record-browser.js';
import { loadScopedClinicalRecords } from './record-exports.js';
import {
  compareVersions,
  getUpdateStatus,
  isUpdateCheckDisabled,
  maybeTriggerAutoUpdate,
  readCachedUpdateStatus,
} from './update.js';

export const MCP_ATTRIBUTION = CLINICAL_BRIEF_ATTRIBUTION;
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
).version;

const READ_ONLY_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const REPORT_ISSUE_TOOL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

const COMMON_SCOPE_PROPERTIES = {
  patient: {
    type: 'string',
    description: 'Case-insensitive substring filter on chart patient label (ignored if server is locked to a patient).',
  },
  patientLabelExact: {
    type: 'string',
    description: 'Exact chart patient label filter (ignored if server is locked to a patient).',
  },
  patientKey: {
    type: 'string',
    description: 'Exact normalized patient key filter (ignored if server is locked to a patient).',
  },
  sourceHost: {
    type: 'string',
    description: 'Restrict records to a specific portal origin host (e.g. mychart.example.org).',
  },
  days: {
    type: 'number',
    description: 'Restrict to the most recent N clinical days.',
  },
  startDate: {
    type: 'string',
    description: 'Inclusive start date filter in YYYY-MM-DD format.',
  },
  endDate: {
    type: 'string',
    description: 'Inclusive end date filter in YYYY-MM-DD format.',
  },
  demo: {
    type: 'boolean',
    description: 'Demo mode flag (honored only when the server was started with --demo; rejected on live stores).',
  },
};

export const MCP_TOOLS = [
  {
    name: 'list_records',
    title: 'List Health Records',
    description: 'List local exported health record metadata with optional category, patient, host, and date filters. Strictly read-only.',
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Filter by category (e.g. test-results, visits, medications, imaging, health-summary).',
        },
        limit: {
          type: 'number',
          description: 'Maximum records to return (default 50, max 500).',
        },
        ...COMMON_SCOPE_PROPERTIES,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_records',
    title: 'Search Health Records',
    description: 'Search across local exported health record titles, clinical notes, lab results, and medications, returning matched excerpts.',
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Case-insensitive search text across titles, notes, lab components, and summaries.',
        },
        category: {
          type: 'string',
          description: 'Optional category filter (e.g. test-results, visits, medications, imaging).',
        },
        limit: {
          type: 'number',
          description: 'Maximum matching records to return (default 25, max 200).',
        },
        ...COMMON_SCOPE_PROPERTIES,
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_record',
    title: 'Get Health Record Details',
    description: 'Read the full text, clinical metadata, quality flags, and attachment metadata for a single record by ID.',
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Exact record ID returned by list_records or search_records.',
        },
        demo: COMMON_SCOPE_PROPERTIES.demo,
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_lab_trends',
    title: 'Get Longitudinal Lab Trends',
    description: 'Compute longitudinal lab trends across exported test results, including deltas, reference-range flags, and directional trends.',
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        analyte: {
          type: 'string',
          description: 'Optional substring filter on lab analyte name (e.g. "A1c", "LDL", "TSH").',
        },
        onlyOutOfRange: {
          type: 'boolean',
          description: 'When true, return only analytes whose latest result is out of reference range.',
        },
        format: {
          type: 'string',
          enum: ['json', 'md'],
          description: 'Primary text output format: structured JSON ("json") or Markdown table ("md", default "json").',
        },
        ...COMMON_SCOPE_PROPERTIES,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_medications',
    title: 'List Medications',
    description: 'Summarize active and historical medications from the local exported store.',
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        activeOnly: {
          type: 'boolean',
          description: 'When true, omit discontinued medications.',
        },
        ...COMMON_SCOPE_PROPERTIES,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_visits',
    title: 'List Visit Notes',
    description: 'Summarize recent clinical visit notes, clinicians, key assessment/plan highlights, and follow-up items.',
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Maximum visit records to return (default 10, max 100).',
        },
        includeFullText: {
          type: 'boolean',
          description: 'Include full stored clinical note text in addition to extracted highlights.',
        },
        ...COMMON_SCOPE_PROPERTIES,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_visit_prep_brief',
    title: 'Get Doctor-Visit Prep Brief',
    description: 'Generate a longitudinal clinical brief combining lab-trend tables, active medications/conditions, recent visit digest, and structured doctor-visit prep questions.',
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['md', 'json'],
          description: 'Output text format: "md" (default) or "json".',
        },
        ...COMMON_SCOPE_PROPERTIES,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'report_issue',
    title: 'Report Issue',
    description: 'Draft or submit a sanitized GitHub issue for Foliofen CLI (zero cloud phone-home). Always call with confirmedByUser=false first, review the draft with the user to confirm zero PHI/secrets/PII, then call again with confirmedByUser=true to submit via gh CLI or obtain a pre-filled GitHub issue URL.',
    annotations: REPORT_ISSUE_TOOL_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ISSUE_REPORT_CATEGORIES,
          description: 'Issue category: bug, wrong_behavior, missing_feature, compatibility, docs, or other.',
        },
        title: {
          type: 'string',
          description: 'Concise single-line issue summary (3-160 characters; no PHI, secrets, PII, or raw home paths).',
        },
        description: {
          type: 'string',
          description: 'Detailed issue description and synthetic reproduction steps (10-4000 characters; never include PHI, clinical notes, MRNs, DOBs, portal IDs, secrets, or raw home paths).',
        },
        toolName: {
          type: 'string',
          description: 'Optional MCP tool or CLI command name (max 80 characters).',
        },
        version: {
          type: 'string',
          description: 'Optional Foliofen CLI version (max 40 characters; auto-populated if omitted).',
        },
        redactedDiagnostics: {
          type: 'string',
          description: 'Optional sanitized doctor/OS/version diagnostics (max 2000 characters; home directories are replaced with ~/; auto-populated if omitted).',
        },
        confirmedByUser: {
          type: 'boolean',
          description: 'Two-step confirmation flag. Keep false (default) to generate a reviewable draft; set true only after the user reviews and approves the exact draft.',
        },
      },
      required: ['category', 'title', 'description'],
      additionalProperties: false,
    },
  },
];

const MCP_TOOLS_BY_NAME = new Map(MCP_TOOLS.map((tool) => [tool.name, tool]));

export const MCP_RESOURCES = [
  {
    uri: 'foliofen://brief/markdown',
    name: 'Longitudinal Clinical Brief (Markdown)',
    description: 'Rendered Markdown clinical brief with lab trends, active medications, recent visits, and visit-prep questions.',
    mimeType: 'text/markdown',
  },
  {
    uri: 'foliofen://brief/json',
    name: 'Longitudinal Clinical Brief (JSON)',
    description: 'Structured JSON clinical brief over the configured local or synthetic demo store.',
    mimeType: 'application/json',
  },
];

const TOOL_HANDLERS = {
  async list_records(args, ctx) {
    const limit = clampLimit(args.limit, 50, 500);
    const { cards, recordsById, scope } = await ctx.loadScopedCards(args, {
      category: args.category || '',
    });
    const rows = cards.slice(0, limit).map((card) => {
      const record = recordsById.get(card.id) || {};
      const date = card.date || record.date || '';
      return {
        id: card.id,
        date,
        dateIso: normalizeClinicalDateForRange(date),
        category: card.category || record.category || '',
        recordType: card.recordType || record.recordType || '',
        patient: card.patient?.label || record.patient?.label || '',
        title: card.title || record.title || '',
        sourceUrl: card.sourceUrl || record.sourceUrl || '',
      };
    });
    const payload = {
      demo: scope.demo,
      totalMatching: cards.length,
      returned: rows.length,
      records: rows,
    };
    return ctx.toolSuccess(JSON.stringify(payload, null, 2), payload);
  },

  async search_records(args, ctx) {
    const query = String(args.query || '').trim();
    if (!query) {
      return ctx.toolError('search_records requires a non-empty query.');
    }
    const limit = clampLimit(args.limit, 25, 200);
    const { cards, recordsById, scope } = await ctx.loadScopedCards(args, {
      category: args.category || '',
      query,
    });
    const matches = cards.slice(0, limit).map((card) => {
      const record = recordsById.get(card.id) || {};
      const fullText = getRecordDisplayText(record, card);
      const date = card.date || record.date || '';
      return {
        id: card.id,
        date,
        dateIso: normalizeClinicalDateForRange(date),
        category: card.category || record.category || '',
        recordType: card.recordType || record.recordType || '',
        patient: card.patient?.label || record.patient?.label || '',
        title: card.title || record.title || '',
        excerpt: buildMatchExcerpt(fullText, query),
        sourceUrl: card.sourceUrl || record.sourceUrl || '',
      };
    });
    const payload = {
      demo: scope.demo,
      query,
      totalMatching: cards.length,
      returned: matches.length,
      matches,
    };
    return ctx.toolSuccess(JSON.stringify(payload, null, 2), payload);
  },

  async get_record(args, ctx) {
    const recordId = String(args.id || '').trim();
    if (!recordId) {
      return ctx.toolError('get_record requires a non-empty id.');
    }
    const { cards, recordsById, scope } = await ctx.loadScopedCards(args);
    const card = cards.find((item) => item.id === recordId);
    const record = card ? recordsById.get(card.id) : null;
    if (!card || !record) {
      return ctx.toolError(`No record found in current scope for id: ${recordId}`);
    }
    const text = getRecordDisplayText(record, card);
    const payload = {
      demo: scope.demo,
      id: record.id,
      patient: record.patient || card.patient || null,
      category: record.category || card.category || '',
      recordType: record.recordType || card.recordType || '',
      title: record.title || card.title || '',
      date: record.date || card.date || '',
      dateIso: normalizeClinicalDateForRange(record.date || card.date || ''),
      summary: record.summary || card.snippet || '',
      text,
      metadata: record.metadata || {},
      quality: summarizeRecordDisplayQuality(card, record),
      attachments: (record.documentAttachments || record.attachments || []).map((att) => ({
        label: att.label || '',
        displayName: att.displayName || '',
        mimeType: att.mimeType || '',
        status: att.status || '',
      })),
      sourceUrl: record.sourceUrl || card.sourceUrl || '',
    };
    return ctx.toolSuccess(JSON.stringify(payload, null, 2), payload);
  },

  async get_lab_trends(args, ctx) {
    const { cards, recordsById, scope } = await ctx.loadScopedCards(args, {
      category: 'test-results',
    });
    const labTrends = extractLabTrends({
      cards,
      recordsById,
      analyte: args.analyte || '',
      onlyOutOfRange: Boolean(args.onlyOutOfRange),
    });
    const markdownTable = formatLabTrendsMarkdownTable(labTrends);
    const payload = {
      demo: scope.demo,
      analyteFilter: args.analyte || '',
      onlyOutOfRange: Boolean(args.onlyOutOfRange),
      count: labTrends.length,
      markdownTable,
      labTrends,
    };
    const text = args.format === 'md' ? markdownTable : JSON.stringify(payload, null, 2);
    return ctx.toolSuccess(text, payload);
  },

  async list_medications(args, ctx) {
    const { cards, recordsById, scope } = await ctx.loadScopedCards(args);
    const medications = extractMedicationsSummary({
      cards,
      recordsById,
      activeOnly: Boolean(args.activeOnly),
    });
    const payload = {
      demo: scope.demo,
      activeOnly: Boolean(args.activeOnly),
      count: medications.length,
      medications,
    };
    return ctx.toolSuccess(JSON.stringify(payload, null, 2), payload);
  },

  async list_visits(args, ctx) {
    const limit = clampLimit(args.limit, 10, 100);
    const { cards, recordsById, scope } = await ctx.loadScopedCards(args, {
      category: 'visits',
    });
    const visits = extractVisitsDigest({
      cards,
      recordsById,
      limit,
      includeFullText: Boolean(args.includeFullText),
    });
    const payload = {
      demo: scope.demo,
      count: visits.length,
      visits,
    };
    return ctx.toolSuccess(JSON.stringify(payload, null, 2), payload);
  },

  async get_visit_prep_brief(args, ctx) {
    const scope = ctx.resolveScope(args);
    const brief = await buildClinicalBrief(scope);
    const markdown = formatClinicalBriefMarkdown(brief);
    const format = args.format === 'json' ? 'json' : 'md';
    const text = format === 'json' ? JSON.stringify(brief, null, 2) : markdown;
    return ctx.toolSuccess(text, brief);
  },

  async report_issue(args, ctx) {
    try {
      const result = await reportIssue(args, ctx.issueOptions);
      return ctx.toolSuccess(JSON.stringify(result, null, 2), result);
    } catch (error) {
      if (error instanceof IssueValidationError) {
        const payload = { error: error.toPayload() };
        return ctx.toolError(JSON.stringify(payload, null, 2), payload);
      }
      throw error;
    }
  },
};

export function createFoliofenMcpServer(serverOptions = {}) {
  const lockedStorePath = serverOptions.storePath || DEFAULT_STORE_PATH;
  const lockedDemo = Boolean(serverOptions.demo);
  const updateOptions = serverOptions.updateOptions || {};
  const issueOptions = serverOptions.issueOptions || {};
  let negotiatedProtocolVersion = SUPPORTED_MCP_PROTOCOL_VERSIONS[0];
  let backgroundUpdateController = null;
  let backgroundUpdateStarted = false;

  const supports20250618 = () => negotiatedProtocolVersion === '2025-06-18';
  const supportsToolAnnotations = () => negotiatedProtocolVersion !== '2024-11-05';

  function prepareInitializeUpdateCheck() {
    const env = updateOptions.env || process.env;
    const allowInTests = Boolean(updateOptions.allowInTests);
    if (updateOptions.enabled === false) return '';
    if (updateOptions.enabled !== true && isUpdateCheckDisabled({ env, allowInTests })) {
      return '';
    }

    const sharedOptions = {
      ...updateOptions,
      env,
      allowInTests,
      currentVersion: updateOptions.currentVersion || PACKAGE_VERSION,
    };
    const cachedStatus = readCachedUpdateStatus(sharedOptions);
    if (cachedStatus.update_available) {
      maybeTriggerAutoUpdate({
        ...sharedOptions,
        status: cachedStatus,
      });
    }

    if (!backgroundUpdateStarted) {
      backgroundUpdateStarted = true;
      backgroundUpdateController = new AbortController();
      const pending = getUpdateStatus({
        ...sharedOptions,
        cachedOnly: false,
        signal: backgroundUpdateController.signal,
      })
        .then((freshStatus) => {
          if (freshStatus?.update_available) {
            maybeTriggerAutoUpdate({
              ...sharedOptions,
              status: freshStatus,
            });
          }
          return freshStatus;
        })
        .catch(() => null);
      if (typeof updateOptions.onBackgroundCheck === 'function') {
        updateOptions.onBackgroundCheck(pending);
      }
    }

    return buildMcpUpdateNotice(cachedStatus);
  }

  function resolveScope(args = {}) {
    if (!lockedDemo && args.demo === true) {
      throw new Error('Cannot enable demo mode on a live clinical MCP server. Start with --demo for synthetic records.');
    }
    return {
      storePath: lockedStorePath,
      demo: lockedDemo,
      patient: serverOptions.patient || args.patient || '',
      patientLabelExact: serverOptions.patientLabelExact || args.patientLabelExact || '',
      patientKey: serverOptions.patientKey || args.patientKey || '',
      sourceHost: serverOptions.sourceHost || args.sourceHost || '',
      days: args.days ?? serverOptions.days,
      startDate: args.startDate || serverOptions.startDate || '',
      endDate: args.endDate || serverOptions.endDate || '',
      now: serverOptions.now,
    };
  }

  async function loadScopedCards(args = {}, { category = '', query = '' } = {}) {
    const scope = resolveScope(args);
    const scoped = await loadScopedClinicalRecords({
      ...scope,
      category,
      query,
    });
    return {
      scope,
      loaded: scoped.loaded,
      cards: scoped.cards,
      recordsById: scoped.recordsById,
      startDate: scoped.startDate,
      endDate: scoped.endDate,
    };
  }

  function makeToolSuccess(text, structuredContent) {
    return {
      content: [{ type: 'text', text }],
      ...(supports20250618() ? { structuredContent } : {}),
      isError: false,
    };
  }

  function makeToolError(text, structuredContent) {
    return {
      content: [{ type: 'text', text: String(text) }],
      ...(supports20250618() && structuredContent !== undefined ? { structuredContent } : {}),
      isError: true,
    };
  }

  const toolContext = {
    loadScopedCards,
    resolveScope,
    issueOptions,
    toolSuccess: makeToolSuccess,
    toolError: makeToolError,
  };

  async function executeTool(name, rawArgs = {}) {
    const tool = MCP_TOOLS_BY_NAME.get(name);
    const handler = TOOL_HANDLERS[name];
    if (!tool || !handler) return null;

    const validationError = validateToolArguments(tool, rawArgs);
    if (validationError) {
      return toolError(validationError);
    }
    const args = rawArgs === undefined ? {} : rawArgs;
    return handler(args, toolContext);
  }

  async function readResource(uri) {
    if (uri !== 'foliofen://brief/markdown' && uri !== 'foliofen://brief/json') {
      return null;
    }
    const brief = await buildClinicalBrief(resolveScope({}));
    if (uri === 'foliofen://brief/markdown') {
      return {
        contents: [{
          uri,
          mimeType: 'text/markdown',
          text: formatClinicalBriefMarkdown(brief),
        }],
      };
    }
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(brief, null, 2),
      }],
    };
  }

  function formatToolsForProtocol() {
    const includeTitle = supports20250618();
    const includeAnnotations = supportsToolAnnotations();
    return MCP_TOOLS.map((tool) => {
      const { title, annotations, ...base } = tool;
      return {
        ...base,
        ...(includeTitle ? { title } : {}),
        ...(includeAnnotations ? { annotations } : {}),
      };
    });
  }

  async function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') {
      return jsonRpcError(message?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 request.');
    }

    const isNotification = !Object.prototype.hasOwnProperty.call(message, 'id');
    const { id, method, params = {} } = message;

    if (typeof method !== 'string' || !method) {
      return isNotification ? null : jsonRpcError(id, -32600, 'Missing method name.');
    }

    if (isNotification) {
      return null;
    }

    if (method === 'initialize') {
      const requestedVersion = String(params?.protocolVersion || '');
      const protocolVersion = SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : SUPPORTED_MCP_PROTOCOL_VERSIONS[0];
      negotiatedProtocolVersion = protocolVersion;
      const serverInfo = {
        name: 'foliofen-cli',
        ...(supports20250618() ? { title: 'Foliofen CLI' } : {}),
        version: PACKAGE_VERSION,
      };
      const updateNotice = prepareInitializeUpdateCheck();
      const baseInstructions = `${MCP_ATTRIBUTION}. Local-first health record MCP server over exported MyChart stores (all 7 clinical tools are strictly read-only with zero clinical record egress and zero store writes; report_issue drafts user-confirmed non-PHI GitHub issues locally). Does not provide medical advice.`;
      const instructions = updateNotice ? `${baseInstructions} ${updateNotice}` : baseInstructions;
      return jsonRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo,
        instructions,
      });
    }

    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }

    if (method === 'tools/list') {
      return jsonRpcResult(id, { tools: formatToolsForProtocol() });
    }

    if (method === 'tools/call') {
      const toolName = String(params?.name || '');
      const tool = MCP_TOOLS_BY_NAME.get(toolName);
      if (!tool) {
        return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
      }
      const validationError = validateToolArguments(tool, params?.arguments);
      if (validationError) {
        return jsonRpcError(id, -32602, validationError);
      }
      try {
        const result = await executeTool(toolName, params?.arguments || {});
        return jsonRpcResult(id, result);
      } catch (error) {
        return jsonRpcResult(id, toolError(error?.message || String(error)));
      }
    }

    if (method === 'resources/list') {
      return jsonRpcResult(id, { resources: MCP_RESOURCES });
    }

    if (method === 'resources/templates/list') {
      return jsonRpcResult(id, { resourceTemplates: [] });
    }

    if (method === 'resources/read') {
      const uri = String(params?.uri || '');
      if (!uri) {
        return jsonRpcError(id, -32602, 'resources/read requires params.uri.');
      }
      try {
        const resource = await readResource(uri);
        if (!resource) {
          return jsonRpcError(id, -32602, `Unknown resource URI: ${uri}`);
        }
        return jsonRpcResult(id, resource);
      } catch (error) {
        return jsonRpcError(id, -32603, error?.message || String(error));
      }
    }

    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }

  return {
    handleMessage,
    executeTool,
    readResource,
    close() {
      backgroundUpdateController?.abort();
    },
    tools: MCP_TOOLS,
    resources: MCP_RESOURCES,
  };
}

export async function runStdioMcpServer({
  input = process.stdin,
  output = process.stdout,
  onWriteError,
  ...serverOptions
} = {}) {
  const server = createFoliofenMcpServer(serverOptions);
  try {
    return await runStdioJsonRpcTransport({
      input,
      output,
      handleMessage: server.handleMessage,
      onWriteError,
    });
  } finally {
    server.close();
  }
}

function buildMcpUpdateNotice(status) {
  if (!status) return '';
  if (status.auto_updated_to && compareVersions(status.auto_updated_to, status.current_version) > 0) {
    return `Foliofen CLI auto-updated to v${status.auto_updated_to} in the background; restart/reload the MCP server to activate.`;
  }
  if (status.update_available && status.latest_version && !status.auto_update_enabled) {
    return `Update available: Foliofen CLI v${status.current_version} -> v${status.latest_version} (${status.upgrade_command}).`;
  }
  return '';
}

function validateToolArguments(tool, rawArgs) {
  if (rawArgs === undefined) {
    const required = tool.inputSchema?.required || [];
    if (required.length) {
      return `Missing required argument for ${tool.name}: ${required[0]}.`;
    }
    return '';
  }
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return `Arguments for ${tool.name} must be a JSON object.`;
  }

  const schema = tool.inputSchema || {};
  const properties = schema.properties || {};

  if (schema.additionalProperties === false) {
    const unexpected = Object.keys(rawArgs).filter((key) => !Object.prototype.hasOwnProperty.call(properties, key));
    if (unexpected.length) {
      return `Unexpected argument(s) for ${tool.name}: ${unexpected.join(', ')}.`;
    }
  }

  for (const key of schema.required || []) {
    if (!Object.prototype.hasOwnProperty.call(rawArgs, key) || rawArgs[key] === undefined || rawArgs[key] === null) {
      return `Missing required argument for ${tool.name}: ${key}.`;
    }
  }

  for (const [key, value] of Object.entries(rawArgs)) {
    if (value === undefined) continue;
    const propSchema = properties[key];
    if (!propSchema) continue;
    if (propSchema.type === 'string' && typeof value !== 'string') {
      return `Argument ${key} for ${tool.name} must be a string.`;
    }
    if (propSchema.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
      return `Argument ${key} for ${tool.name} must be a finite number.`;
    }
    if (propSchema.type === 'boolean' && typeof value !== 'boolean') {
      return `Argument ${key} for ${tool.name} must be a boolean.`;
    }
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(value)) {
      return `Invalid value for ${key} in ${tool.name}: expected one of ${propSchema.enum.join(', ')}.`;
    }
    if ((schema.required || []).includes(key) && propSchema.type === 'string' && !value.trim()) {
      return `${tool.name} requires a non-empty ${key}.`;
    }
  }

  return '';
}

function clampLimit(value, fallback, max) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.min(Math.floor(num), max);
}

function buildMatchExcerpt(text = '', query = '') {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (!query) return clean.slice(0, 280);
  const lower = clean.toLowerCase();
  const idx = lower.indexOf(query.toLowerCase());
  if (idx < 0) return clean.slice(0, 280);
  const start = Math.max(0, idx - 80);
  const end = Math.min(clean.length, idx + query.length + 180);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

function toolError(message) {
  return {
    content: [{ type: 'text', text: String(message) }],
    isError: true,
  };
}
