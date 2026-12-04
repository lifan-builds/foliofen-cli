// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
const HEADER_PREFIX_REGEX = /^(?:content-length|content-type)\s*:/i;
const CONTENT_LENGTH_HEADER_REGEX = /(?:^|\r?\n)content-length\s*:\s*(\d+)\s*(?:\r?\n|$)/i;

export function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

export function jsonRpcError(id, code, message) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message },
  };
}

export function runStdioJsonRpcTransport({
  input = process.stdin,
  output = process.stdout,
  handleMessage,
  onWriteError,
} = {}) {
  let buffer = Buffer.alloc(0);
  let queue = Promise.resolve();
  let ended = false;

  const safeWriteResponse = (payload, framing) => {
    try {
      const serialized = JSON.stringify(payload);
      if (framing === 'content-length') {
        const byteLength = Buffer.byteLength(serialized, 'utf8');
        output.write(`Content-Length: ${byteLength}\r\n\r\n${serialized}`);
      } else {
        output.write(`${serialized}\n`);
      }
    } catch (error) {
      onWriteError?.(error);
    }
  };

  const safeHandleMessage = async (item) => {
    try {
      return await handleMessage(item);
    } catch (error) {
      const hasId = Boolean(item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, 'id'));
      if (!hasId) return null;
      return jsonRpcError(item.id ?? null, -32603, error?.message || String(error));
    }
  };

  const dispatchFrame = (rawJson, framing) => {
    queue = queue
      .then(async () => {
        let parsed;
        try {
          parsed = JSON.parse(rawJson);
        } catch {
          safeWriteResponse(jsonRpcError(null, -32700, 'Parse error: invalid JSON.'), framing);
          return;
        }

        if (Array.isArray(parsed)) {
          if (!parsed.length) {
            safeWriteResponse(jsonRpcError(null, -32600, 'Invalid empty JSON-RPC batch.'), framing);
            return;
          }
          const batchResponses = (await Promise.all(parsed.map((item) => safeHandleMessage(item))))
            .filter(Boolean);
          if (batchResponses.length) {
            safeWriteResponse(batchResponses, framing);
          }
          return;
        }

        const response = await safeHandleMessage(parsed);
        if (response) {
          safeWriteResponse(response, framing);
        }
      })
      .catch((error) => {
        onWriteError?.(error);
      });
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      let leadingOffset = 0;
      while (
        leadingOffset < buffer.length
        && (
          buffer[leadingOffset] === 0x0d
          || buffer[leadingOffset] === 0x0a
          || buffer[leadingOffset] === 0x20
          || buffer[leadingOffset] === 0x09
        )
      ) {
        leadingOffset += 1;
      }
      if (leadingOffset > 0) {
        buffer = buffer.subarray(leadingOffset);
      }
      if (!buffer.length) break;

      const prefix = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii');
      if (HEADER_PREFIX_REGEX.test(prefix)) {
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
        const match = headerText.match(CONTENT_LENGTH_HEADER_REGEX);
        if (!match) {
          buffer = buffer.subarray(headerEnd + sepLen);
          safeWriteResponse(jsonRpcError(null, -32700, 'Invalid Content-Length header.'), 'content-length');
          continue;
        }
        const contentLength = Number.parseInt(match[1], 10);
        if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
          buffer = buffer.subarray(headerEnd + sepLen);
          safeWriteResponse(jsonRpcError(null, -32700, 'Invalid Content-Length header.'), 'content-length');
          continue;
        }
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
    const onOutputError = (err) => {
      onWriteError?.(err);
    };

    const cleanup = () => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('close', onEnd);
      input.off('error', onError);
      output.off?.('error', onOutputError);
    };

    const onData = (chunk) => {
      const nextChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      buffer = buffer.length ? Buffer.concat([buffer, nextChunk]) : nextChunk;
      drainBuffer();
    };

    const onEnd = () => {
      if (ended) return;
      ended = true;
      if (buffer.length > 0) {
        const trailing = buffer.toString('utf8').trim();
        buffer = Buffer.alloc(0);
        if (trailing) dispatchFrame(trailing, 'newline');
      }
      cleanup();
      queue.then(resolve, reject);
    };

    const onError = (err) => {
      if (ended) return;
      ended = true;
      cleanup();
      reject(err);
    };

    output.on?.('error', onOutputError);
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('close', onEnd);
    input.on('error', onError);
    input.resume?.();
  });
}
