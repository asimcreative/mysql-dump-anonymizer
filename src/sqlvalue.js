// MySQL literal handling.
//
// The whole tool works on "byte strings": JavaScript strings decoded as
// latin1, where every char code is exactly one byte of the dump. That keeps
// untouched bytes identical on output (even invalid UTF-8 or raw binary in
// strings) and lets us decode real text only where a value is rewritten.

const UNESCAPE = {
  '0': '\x00',
  "'": "'",
  '"': '"',
  b: '\x08',
  n: '\n',
  r: '\r',
  t: '\t',
  Z: '\x1a',
  '\\': '\\',
  // \% and \_ keep their backslash outside LIKE patterns
  '%': '\\%',
  _: '\\_',
};

/** Decodes the body of a quoted MySQL string (without the quotes). */
export function unescapeString(body, quote = "'") {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && i + 1 < body.length) {
      const n = body[++i];
      out += Object.prototype.hasOwnProperty.call(UNESCAPE, n) ? UNESCAPE[n] : n;
    } else if (c === quote && body[i + 1] === quote) {
      out += quote;
      i++;
    } else {
      out += c;
    }
  }
  return out;
}

/** Escapes a byte string the way mysqldump does and wraps it in quotes. */
export function quoteString(bytes) {
  let out = "'";
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    switch (c) {
      case '\x00': out += '\\0'; break;
      case '\n': out += '\\n'; break;
      case '\r': out += '\\r'; break;
      case '\x1a': out += '\\Z'; break;
      case '\\': out += '\\\\'; break;
      case "'": out += "\\'"; break;
      case '"': out += '\\"'; break;
      default: out += c;
    }
  }
  return out + "'";
}

export function utf8ToBytes(text) {
  return Buffer.from(String(text), 'utf8').toString('latin1');
}

export function bytesToUtf8(bytes) {
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Classifies the raw text of one value from a VALUES tuple.
 *
 * Returns { kind, raw, bytes?, prefix? } where kind is one of
 * 'null' | 'number' | 'string' | 'hex' | 'bit' | 'expr'.
 * For strings `bytes` is the decoded byte string and `prefix` keeps a
 * charset introducer such as "_binary " or "_utf8mb4" untouched.
 */
export function parseValue(raw) {
  const v = raw.trim();
  if (/^null$/i.test(v)) return { kind: 'null', raw };
  if (NUMBER.test(v)) return { kind: 'number', raw };

  let m = /^(_[A-Za-z0-9]+\s*)?(['"])([\s\S]*)\2$/.exec(v);
  if (m) {
    return { kind: 'string', raw, prefix: m[1] || '', quote: m[2], bytes: unescapeString(m[3], m[2]) };
  }
  m = /^0x([0-9a-fA-F]*)$/.exec(v) || /^[xX]'([0-9a-fA-F]*)'$/.exec(v);
  if (m) {
    const hex = m[1].length % 2 ? '0' + m[1] : m[1];
    return { kind: 'hex', raw, bytes: Buffer.from(hex, 'hex').toString('latin1') };
  }
  if (/^[bB]'[01]*'$|^0b[01]+$/.test(v)) return { kind: 'bit', raw };
  return { kind: 'expr', raw };
}

/**
 * Renders a replacement value in the style of the original literal.
 * `out` is { type: 'null' } | { type: 'raw', text } | { type: 'bytes', bytes, numeric? }.
 */
export function renderValue(original, out) {
  if (out.type === 'null') return 'NULL';
  if (out.type === 'raw') return out.text;
  const bytes = out.bytes;
  if (original.kind === 'hex') {
    return bytes.length === 0 ? "''" : '0x' + Buffer.from(bytes, 'latin1').toString('hex').toUpperCase();
  }
  if (original.kind === 'number' && out.numeric && /^-?\d+$/.test(bytes)) return bytes;
  if (original.kind === 'string' && original.prefix) return original.prefix + quoteString(bytes);
  return quoteString(bytes);
}
