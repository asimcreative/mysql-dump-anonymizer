// A small YAML subset parser, enough for configuration files, so the tool
// keeps zero dependencies. Supported: block mappings and sequences (also
// "- key: value" items), flow [lists] and {maps}, single and double quoted
// strings, plain scalars (null, ~, true, false, numbers, text) and # comments.
// Not supported: anchors/aliases, tags, multi-line scalars (| and >),
// multiple documents. Unsupported syntax raises an error with a line number.

class YamlError extends Error {
  constructor(message, line) {
    super(line ? `YAML line ${line}: ${message}` : `YAML: ${message}`);
  }
}

function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if ((c === '"' || c === "'") && /(^|[\s:,[{-])$/.test(text.slice(0, i).trimEnd().slice(-1))) {
      // A quote only opens a string at the start of a scalar; an apostrophe
      // inside plain text (O'Brien, it's) is an ordinary character.
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i);
    }
  }
  return text;
}

function unquoteDouble(body, line) {
  return body.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (all, e) => {
    if (e[0] === 'u') return String.fromCharCode(parseInt(e.slice(1), 16));
    const map = { n: '\n', t: '\t', r: '\r', '0': '\0', '"': '"', '\\': '\\', '/': '/', ' ': ' ' };
    if (!(e in map)) throw new YamlError(`unknown escape \\${e}`, line);
    return map[e];
  });
}

function plainScalar(text) {
  const v = text.trim();
  if (v === '' || v === '~' || v === 'null' || v === 'Null' || v === 'NULL') return null;
  if (/^(true|True|TRUE)$/.test(v)) return true;
  if (/^(false|False|FALSE)$/.test(v)) return false;
  if (/^[-+]?\d+$/.test(v)) return Number(v);
  if (/^[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?$/.test(v)) return Number(v);
  return v;
}

/** Parses a flow value or scalar starting at s[pos]; returns [value, nextPos]. */
function parseFlow(s, pos, line, inFlow) {
  while (s[pos] === ' ') pos++;
  const c = s[pos];
  if (c === '[' || c === '{') {
    const isList = c === '[';
    const close = isList ? ']' : '}';
    const out = isList ? [] : {};
    pos++;
    for (;;) {
      while (s[pos] === ' ') pos++;
      if (s[pos] === close) return [out, pos + 1];
      if (pos >= s.length) throw new YamlError(`unclosed ${c}`, line);
      if (isList) {
        const [v, p] = parseFlow(s, pos, line, true);
        out.push(v);
        pos = p;
      } else {
        const [k, p] = parseFlow(s, pos, line, true);
        pos = p;
        while (s[pos] === ' ') pos++;
        if (s[pos] !== ':') throw new YamlError('expected ":" in flow mapping', line);
        const [v, p2] = parseFlow(s, pos + 1, line, true);
        out[String(k)] = v;
        pos = p2;
      }
      while (s[pos] === ' ') pos++;
      if (pos >= s.length) throw new YamlError(`unclosed ${c}`, line);
      if (s[pos] === ',') pos++;
      else if (s[pos] !== close) throw new YamlError(`expected "," or "${close}"`, line);
    }
  }
  if (c === '"') {
    let i = pos + 1;
    while (i < s.length && s[i] !== '"') i += s[i] === '\\' ? 2 : 1;
    if (i >= s.length) throw new YamlError('unclosed double quote', line);
    return [unquoteDouble(s.slice(pos + 1, i), line), i + 1];
  }
  if (c === "'") {
    let i = pos + 1;
    let out = '';
    for (;;) {
      if (i >= s.length) throw new YamlError('unclosed single quote', line);
      if (s[i] === "'") {
        if (s[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        return [out, i + 1];
      }
      out += s[i++];
    }
  }
  // plain scalar: up to the end, or up to , ] } : inside flow collections
  let i = pos;
  if (inFlow) {
    while (i < s.length && !',]}'.includes(s[i]) && !(s[i] === ':' && (s[i + 1] === ' ' || s[i + 1] === undefined || ',]}'.includes(s[i + 1])))) i++;
  } else {
    i = s.length;
  }
  return [plainScalar(s.slice(pos, i)), i];
}

function parseValueText(text, line) {
  const t = text.trim();
  const [v, end] = parseFlow(t, 0, line, false);
  if (t.slice(end).trim() !== '') throw new YamlError(`unexpected text after value: ${t.slice(end).trim()}`, line);
  return v;
}

const KEY_RE = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#[\]{},:-][^:]*?|-[^\s:][^:]*?)\s*:(?:\s+(.*))?$/;

function splitKey(content, line) {
  const m = KEY_RE.exec(content);
  if (!m) return null;
  let key = m[1];
  if (key[0] === '"' || key[0] === "'") key = parseValueText(key, line);
  return { key: String(key), rest: m[2] === undefined ? '' : m[2] };
}

function parseBlock(lines, i, indent) {
  if (lines[i].content === '-' || lines[i].content.startsWith('- ')) return parseSequence(lines, i, indent);
  return parseMapping(lines, i, indent);
}

function childValue(lines, i, indent, line) {
  // The value of "key:" with nothing after it is the following deeper block.
  if (i < lines.length && lines[i].indent > indent) return parseBlock(lines, i, lines[i].indent);
  // A sequence may sit at the same indent as its parent key.
  if (i < lines.length && lines[i].indent === indent && (lines[i].content === '-' || lines[i].content.startsWith('- '))) {
    return parseSequence(lines, i, indent);
  }
  void line;
  return [null, i];
}

function parseMapping(lines, i, indent) {
  const out = {};
  while (i < lines.length && lines[i].indent === indent) {
    const { content, line } = lines[i];
    if (content === '-' || content.startsWith('- ')) break;
    const kv = splitKey(content, line);
    if (!kv) throw new YamlError(`expected "key: value", got: ${content}`, line);
    if (Object.prototype.hasOwnProperty.call(out, kv.key)) throw new YamlError(`duplicate key "${kv.key}"`, line);
    i++;
    if (kv.rest.trim() === '') {
      const [v, next] = childValue(lines, i, indent, line);
      out[kv.key] = v;
      i = next;
    } else {
      if (/^[|>]/.test(kv.rest.trim())) throw new YamlError('multi-line strings (| and >) are not supported', line);
      if (/^[&*!]/.test(kv.rest.trim())) throw new YamlError('anchors, aliases and tags are not supported', line);
      out[kv.key] = parseValueText(kv.rest, line);
    }
  }
  if (i < lines.length && lines[i].indent > indent) throw new YamlError('unexpected indentation', lines[i].line);
  return [out, i];
}

function parseSequence(lines, i, indent) {
  const out = [];
  while (i < lines.length && lines[i].indent === indent && (lines[i].content === '-' || lines[i].content.startsWith('- '))) {
    const { content, line, raw } = lines[i];
    const item = content.slice(1).trimStart();
    if (item === '') {
      i++;
      const [v, next] = i < lines.length && lines[i].indent > indent ? parseBlock(lines, i, lines[i].indent) : [null, i];
      out.push(v);
      i = next;
      continue;
    }
    const kv = item[0] !== '[' && item[0] !== '{' ? splitKey(item, line) : null;
    if (kv) {
      // "- key: value" starts a mapping whose keys line up with "key".
      const itemIndent = raw.indexOf(item);
      lines[i] = { indent: itemIndent, content: item, line, raw };
      const [v, next] = parseMapping(lines, i, itemIndent);
      out.push(v);
      i = next;
    } else {
      out.push(parseValueText(item, line));
      i++;
    }
  }
  return [out, i];
}

export function parseYaml(text) {
  const lines = [];
  const src = String(text).replace(/^﻿/, '').split(/\r?\n/);
  for (let n = 0; n < src.length; n++) {
    const raw = src[n];
    if (/^\s*(---|\.\.\.)\s*$/.test(raw)) {
      if (lines.length) throw new YamlError('multiple documents are not supported', n + 1);
      continue;
    }
    const stripped = stripComment(raw).replace(/\s+$/, '');
    if (stripped.trim() === '') continue;
    const lead = /^[ \t]*/.exec(stripped)[0];
    if (lead.includes('\t')) throw new YamlError('tabs are not allowed for indentation', n + 1);
    lines.push({ indent: lead.length, content: stripped.slice(lead.length), line: n + 1, raw: stripped });
  }
  if (lines.length === 0) return null;
  const first = lines[0];
  if (!first.content.startsWith('-') && !splitKey(first.content, first.line)) {
    if (lines.length > 1) throw new YamlError('expected a mapping or a sequence', first.line);
    return parseValueText(first.content, first.line);
  }
  const [value, next] = parseBlock(lines, 0, first.indent);
  if (next < lines.length) throw new YamlError('unexpected content (check indentation)', lines[next].line);
  return value;
}
