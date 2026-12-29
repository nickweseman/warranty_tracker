import { ALLOWED_ATTACHMENT_MIME_TYPES, MAX_ATTACHMENT_BYTES } from './schemas';

export interface ParsedEmailAttachment {
  filename: string;
  mimeType: string;
  data: Uint8Array;
}

export interface ParsedMimeEmail {
  from: string;
  subject: string;
  messageId?: string;
  textBody: string;
  attachments: ParsedEmailAttachment[];
}

function unfoldHeaders(rawHeaderBlock: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = rawHeaderBlock.replace(/\r\n/g, '\n').split('\n');
  let currentKey = '';
  let currentVal = '';

  for (const line of lines) {
    if (/^[ \t]/.test(line) && currentKey) {
      currentVal += ' ' + line.trim();
    } else {
      if (currentKey) {
        map.set(currentKey, currentVal);
      }
      const colon = line.indexOf(':');
      if (colon > 0) {
        currentKey = line.slice(0, colon).trim().toLowerCase();
        currentVal = line.slice(colon + 1).trim();
      } else {
        currentKey = '';
        currentVal = '';
      }
    }
  }
  if (currentKey) {
    map.set(currentKey, currentVal);
  }
  return map;
}

function splitHeaderAndBody(raw: string): { headers: Map<string, string>; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n');
  const sepIdx = normalized.indexOf('\n\n');
  if (sepIdx < 0) {
    return { headers: unfoldHeaders(normalized), body: '' };
  }
  return {
    headers: unfoldHeaders(normalized.slice(0, sepIdx)),
    body: normalized.slice(sepIdx + 2),
  };
}

function decodeQuotedPrintable(input: string): Uint8Array {
  const joined = input.replace(/=\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < joined.length; i++) {
    if (joined[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
      bytes.push(parseInt(joined.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(joined.charCodeAt(i) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function decodeBase64(input: string): Uint8Array {
  const cleaned = input.replace(/\s+/g, '');
  try {
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

function decodeBodyBytes(body: string, transferEncoding: string): Uint8Array {
  const enc = transferEncoding.trim().toLowerCase();
  if (enc === 'base64') return decodeBase64(body);
  if (enc === 'quoted-printable') return decodeQuotedPrintable(body);
  return new TextEncoder().encode(body);
}

function decodeMimeWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([BQbq])\?([^?]+)\?=/g, (_match, _charset, encoding, text) => {
    try {
      if (encoding.toUpperCase() === 'B') {
        return new TextDecoder('utf-8').decode(decodeBase64(text));
      }
      const qp = text.replace(/_/g, ' ');
      return new TextDecoder('utf-8').decode(decodeQuotedPrintable(qp));
    } catch {
      return text;
    }
  });
}

function extractParam(headerValue: string, paramName: string): string | undefined {
  const regex = new RegExp(`(?:^|;)\\s*${paramName}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i');
  const m = headerValue.match(regex);
  if (!m) return undefined;
  return decodeMimeWords((m[1] ?? m[2] ?? '').trim());
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 120) : 'attachment';
}

function collectParts(
  headers: Map<string, string>,
  body: string,
  plainTexts: string[],
  htmlTexts: string[],
  attachments: ParsedEmailAttachment[],
  depth = 0
): void {
  if (depth > 6) return;

  const contentType = headers.get('content-type') ?? 'text/plain';
  const mimeType = contentType.split(';')[0].trim().toLowerCase();
  const disposition = (headers.get('content-disposition') ?? '').toLowerCase();
  const transferEncoding = headers.get('content-transfer-encoding') ?? '';

  if (mimeType.startsWith('multipart/')) {
    const boundary = extractParam(contentType, 'boundary');
    if (!boundary) return;
    const marker = `--${boundary}`;
    const segments = body.split(marker);
    for (let i = 1; i < segments.length; i++) {
      let segment = segments[i];
      if (segment.startsWith('--')) break;
      segment = segment.replace(/^\n/, '').replace(/\n$/, '');
      if (!segment.trim()) continue;
      const part = splitHeaderAndBody(segment);
      collectParts(part.headers, part.body, plainTexts, htmlTexts, attachments, depth + 1);
    }
    return;
  }

  const filename =
    extractParam(headers.get('content-disposition') ?? '', 'filename') ??
    extractParam(contentType, 'name');
  const isAttachment =
    disposition.startsWith('attachment') ||
    Boolean(
      filename &&
        mimeType !== 'text/plain' &&
        mimeType !== 'text/html'
    );

  if (isAttachment) {
    if (
      attachments.length < 5 &&
      (ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(mimeType)
    ) {
      const data = decodeBodyBytes(body, transferEncoding);
      if (data.byteLength > 0 && data.byteLength <= MAX_ATTACHMENT_BYTES) {
        attachments.push({
          filename: sanitizeFilename(filename ?? 'attachment'),
          mimeType,
          data,
        });
      }
    }
    return;
  }

  if (mimeType === 'text/plain') {
    const decoded = new TextDecoder('utf-8').decode(
      decodeBodyBytes(body, transferEncoding)
    );
    if (decoded.trim()) plainTexts.push(decoded.trim());
  } else if (mimeType === 'text/html') {
    const decoded = new TextDecoder('utf-8').decode(
      decodeBodyBytes(body, transferEncoding)
    );
    if (decoded.trim()) htmlTexts.push(decoded.trim());
  }
}

export function parseMimeEmail(rawBytes: Uint8Array | string): ParsedMimeEmail {
  const rawStr =
    typeof rawBytes === 'string'
      ? rawBytes
      : new TextDecoder('utf-8').decode(rawBytes);

  const { headers, body } = splitHeaderAndBody(rawStr);
  const from = decodeMimeWords(headers.get('from') ?? 'unknown');
  const subject = decodeMimeWords(headers.get('subject') ?? '(No Subject)');
  const messageId = headers.get('message-id')?.trim();

  const plainTexts: string[] = [];
  const htmlTexts: string[] = [];
  const attachments: ParsedEmailAttachment[] = [];

  collectParts(headers, body, plainTexts, htmlTexts, attachments);

  const textBody =
    plainTexts.length > 0
      ? plainTexts.join('\n\n')
      : htmlTexts.length > 0
        ? stripHtmlTags(htmlTexts.join('\n\n'))
        : body.trim();

  return {
    from,
    subject,
    messageId: messageId || undefined,
    textBody,
    attachments,
  };
}
