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
import {
  getRecentClinicalDateRange,
  normalizeClinicalDateForRange,
} from './clinical-dates.js';
import { filterCardsByRecordDateRange } from './markdown-export.js';
import { DEFAULT_STORE_PATH } from './paths.js';
import {
  getRecordDisplayText,
  summarizeRecordDisplayQuality,
} from './record-browser.js';
import {
  filterRecordCards,
  readLocalClinicalRecords,
} from './record-exports.js';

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
    description: 'Use built-in deterministic synthetic demo records instead of the local store.',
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
];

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

export function createFoliofenMcpServer(serverOptions = {}) {
  const lockedStorePath = serverOptions.storePath || DEFAULT_STORE_PATH;
  const lockedDemo = Boolean(serverOptions.demo);

  function resolveScope(args = {}) {
    const demo = lockedDemo ? true : Boolean(args.demo);
    return {
      storePath: lockedStorePath,
      demo,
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
    if (scope.days !== undefined && scope.days !== null && (!Number.isFinite(Number(scope.days)) || Number(scope.days) < 1)) {
      throw new Error('days must be a positive number.');
    }
    const loaded = await readLocalClinicalRecords({
      storePath: scope.storePath,
      demo: scope.demo,
    });
    const referenceNow = scope.now || (scope.demo && loaded.generatedAt ? new Date(loaded.generatedAt) : new Date());
    const filtered = filterRecordCards({
      cards: loaded.cards,
      records: loaded.records,
      patient: scope.patient,
      patientLabelExact: scope.patientLabelExact,
      patientKey: scope.patientKey,
      sourceHost: scope.sourceHost,
      category,
      query,
    });

    let startDate = String(scope.startDate || '').trim();
    let endDate = String(scope.endDate || '').trim();
    if (scope.days !== undefined && scope.days !== null) {
      const range = getRecentClinicalDateRange({
        days: Number(scope.days),
        startDate,
        endDate,
        now: referenceNow,
      });
      startDate = range.startDate;
      endDate = range.endDate;
    }

    const cards = (startDate || endDate)
      ? filterCardsByRecordDateRange(filtered.cards, filtered.recordsById, { startDate, endDate })
      : filtered.cards;

    return {
      scope,
      loaded,
      cards,
      recordsById: filtered.recordsById,
      startDate,
      endDate,
    };
  }

  async function executeTool(name, rawArgs = {}) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

    if (name === 'list_records') {
      const limit = clampLimit(args.limit, 50, 500);
      const { cards, recordsById, scope } = await loadScopedCards(args, {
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
      return toolSuccess(JSON.stringify(payload, null, 2), payload);
    }

    if (name === 'search_records') {
      const query = String(args.query || '').trim();
      const limit = clampLimit(args.limit, 25, 200);
      const { cards, recordsById, scope } = await loadScopedCards(args, {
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
      return toolSuccess(JSON.stringify(payload, null, 2), payload);
    }

    if (name === 'get_record') {
      const recordId = String(args.id || '').trim();
      if (!recordId) {
        return toolError('get_record requires a non-empty id.');
      }
      const { cards, recordsById, scope } = await loadScopedCards(args);
      const card = cards.find((item) => item.id === recordId);
      const record = card ? recordsById.get(card.id) : null;
      if (!card || !record) {
        return toolError(`No record found in current scope for id: ${recordId}`);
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
      return toolSuccess(JSON.stringify(payload, null, 2), payload);
    }

    if (name === 'get_lab_trends') {
      const { cards, recordsById, scope } = await loadScopedCards(args, {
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
      return toolSuccess(text, payload);
    }

    if (name === 'list_medications') {
      const { cards, recordsById, scope } = await loadScopedCards(args);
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
      return toolSuccess(JSON.stringify(payload, null, 2), payload);
    }

    if (name === 'list_visits') {
      const limit = clampLimit(args.limit, 10, 100);
      const { cards, recordsById, scope } = await loadScopedCards(args, {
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
      return toolSuccess(JSON.stringify(payload, null, 2), payload);
    }

    if (name === 'get_visit_prep_brief') {
      const scope = resolveScope(args);
      const brief = await buildClinicalBrief(scope);
      const markdown = formatClinicalBriefMarkdown(brief);
      const format = args.format === 'json' ? 'json' : 'md';
      const text = format === 'json' ? JSON.stringify(brief, null, 2) : markdown;
      return toolSuccess(text, brief);
    }

    return null;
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
      return jsonRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: {
          name: 'foliofen-cli',
          title: 'Foliofen CLI',
          version: PACKAGE_VERSION,
          attribution: MCP_ATTRIBUTION,
        },
        instructions: `${MCP_ATTRIBUTION}. Strictly read-only local health record MCP server over exported MyChart stores (zero network egress, zero disk writes). Does not provide medical advice.`,
      });
    }

    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }

    if (method === 'tools/list') {
      return jsonRpcResult(id, { tools: MCP_TOOLS });
    }

    if (method === 'tools/call') {
      const toolName = String(params?.name || '');
      if (!toolName || !MCP_TOOLS.some((tool) => tool.name === toolName)) {
        return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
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
    tools: MCP_TOOLS,
    resources: MCP_RESOURCES,
  };
}

export async function runStdioMcpServer({
  input = process.stdin,
  output = process.stdout,
  ...serverOptions
} = {}) {
  const server = createFoliofenMcpServer(serverOptions);
  let buffer = Buffer.alloc(0);
  let queue = Promise.resolve();

  const writeResponse = (payload, framing) => {
    const serialized = JSON.stringify(payload);
    if (framing === 'content-length') {
      const byteLength = Buffer.byteLength(serialized, 'utf8');
      output.write(`Content-Length: ${byteLength}\r\n\r\n${serialized}`);
    } else {
      output.write(`${serialized}\n`);
    }
  };

  const dispatchFrame = (rawJson, framing) => {
    queue = queue.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        writeResponse(jsonRpcError(null, -32700, 'Parse error: invalid JSON.'), framing);
        return;
      }

      if (Array.isArray(parsed)) {
        if (!parsed.length) {
          writeResponse(jsonRpcError(null, -32600, 'Invalid empty JSON-RPC batch.'), framing);
          return;
        }
        const batchResponses = (await Promise.all(parsed.map((item) => server.handleMessage(item))))
          .filter(Boolean);
        if (batchResponses.length) {
          writeResponse(batchResponses, framing);
        }
        return;
      }

      const response = await server.handleMessage(parsed);
      if (response) {
        writeResponse(response, framing);
      }
    });
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      let leadingOffset = 0;
      while (leadingOffset < buffer.length && (buffer[leadingOffset] === 0x0d || buffer[leadingOffset] === 0x0a || buffer[leadingOffset] === 0x20 || buffer[leadingOffset] === 0x09)) {
        leadingOffset += 1;
      }
      if (leadingOffset > 0) {
        buffer = buffer.subarray(leadingOffset);
      }
      if (!buffer.length) break;

      const prefix = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii');
      if (/^content-length:/i.test(prefix)) {
        const crlfSep = buffer.indexOf('\r\n\r\n');
        const lfSep = buffer.indexOf('\n\n');
        let headerEnd = -1;
        let sepLen = 0;
        if (crlfSep >= 0 && (lfSep < 0 || crlfSep < lfSep)) {
          headerEnd = crlfSep;
          sepLen = 4;
        } else if (lfSep >= 0) {
          headerEnd = lfSep;
          sepLen = 2;
        }
        if (headerEnd < 0) break;

        const headerText = buffer.subarray(0, headerEnd).toString('ascii');
        const match = headerText.match(/content-length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(headerEnd + sepLen);
          writeResponse(jsonRpcError(null, -32700, 'Invalid Content-Length header.'), 'content-length');
          continue;
        }
        const contentLength = Number.parseInt(match[1], 10);
        const bodyStart = headerEnd + sepLen;
        if (buffer.length < bodyStart + contentLength) break;

        const rawJson = buffer.subarray(bodyStart, bodyStart + contentLength).toString('utf8');
        buffer = buffer.subarray(bodyStart + contentLength);
        dispatchFrame(rawJson, 'content-length');
        continue;
      }

      const newlineIdx = buffer.indexOf(0x0a);
      if (newlineIdx < 0) break;
      const line = buffer.subarray(0, newlineIdx).toString('utf8').trim();
      buffer = buffer.subarray(newlineIdx + 1);
      if (line) {
        dispatchFrame(line, 'newline');
      }
    }
  };

  return new Promise((resolve, reject) => {
    const onData = (chunk) => {
      const nextChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      buffer = buffer.length ? Buffer.concat([buffer, nextChunk]) : nextChunk;
      drainBuffer();
    };

    const onEnd = () => {
      if (buffer.length > 0) {
        const trailing = buffer.toString('utf8').trim();
        buffer = Buffer.alloc(0);
        if (trailing) dispatchFrame(trailing, 'newline');
      }
      cleanup();
      queue.then(resolve, reject);
    };

    const onError = (err) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('close', onEnd);
      input.off('error', onError);
    };

    input.on('data', onData);
    input.on('end', onEnd);
    input.on('close', onEnd);
    input.on('error', onError);
    input.resume?.();
  });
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

function toolSuccess(text, structuredContent) {
  return {
    content: [{ type: 'text', text }],
    structuredContent,
    isError: false,
  };
}

function toolError(message) {
  return {
    content: [{ type: 'text', text: String(message) }],
    isError: true,
  };
}

function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function jsonRpcError(id, code, message) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message },
  };
}
