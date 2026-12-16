// Reads column names from CREATE TABLE statements so that INSERTs without a
// column list (the mysqldump default) can be mapped to column names.

/** `a``b` -> a`b ; plain identifiers are returned as is. */
export function unquoteIdent(text) {
  const t = text.trim();
  if (t.startsWith('`') && t.endsWith('`') && t.length >= 2) return t.slice(1, -1).replace(/``/g, '`');
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) return t.slice(1, -1).replace(/""/g, '"');
  return t;
}

const IDENT = '(?:`(?:[^`]|``)+`|[A-Za-z0-9_$]+)';

/** Splits "`db`.`table`" or "table" into { db, table }. */
export function splitTableRef(ref) {
  const m = new RegExp(`^(${IDENT})(?:\\s*\\.\\s*(${IDENT}))?$`).exec(ref.trim());
  if (!m) return { db: null, table: unquoteIdent(ref) };
  return m[2] ? { db: unquoteIdent(m[1]), table: unquoteIdent(m[2]) } : { db: null, table: unquoteIdent(m[1]) };
}

export const TABLE_REF = `${IDENT}(?:\\s*\\.\\s*${IDENT})?`;

/**
 * Splits text on commas that are not inside parentheses, quotes or
 * backticks: "`a` int, `b` decimal(10,2), KEY (`a`)" -> 3 parts.
 */
export function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote !== '`') i++;
      else if (c === quote) {
        if (text[i + 1] === quote) i++;
        else quote = null;
      }
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p !== '');
}

const NOT_COLUMNS = /^(?:PRIMARY|KEY|UNIQUE|INDEX|CONSTRAINT|FOREIGN|FULLTEXT|SPATIAL|CHECK|PERIOD)\b/i;

/**
 * Parses one column definition. Returns { name, computed } or null for
 * keys, indexes and constraints.
 */
export function parseColumnDef(def) {
  const d = def.trim();
  if (NOT_COLUMNS.test(d)) return null;
  const m = /^(`(?:[^`]|``)+`|"(?:[^"]|"")+"|[A-Za-z_$][A-Za-z0-9_$]*)\s+([\s\S]*)$/.exec(d);
  if (!m) return null;
  const rest = m[2];
  // Computed (virtual or stored) columns: "... ALWAYS AS (expr)" or "type AS (expr)".
  const computed = /\bALWAYS\s+AS\s*\(/i.test(rest) || /^\S+(?:\([^)]*\))?\s+AS\s*\(/i.test(rest);
  return { name: unquoteIdent(m[1]), computed };
}

/** Column definitions of a CREATE TABLE body (the text between the outer parentheses). */
export function parseCreateBody(body) {
  return splitTopLevel(body).map(parseColumnDef).filter(Boolean);
}

/**
 * Incrementally collects a CREATE TABLE body across lines. Feed it the text
 * after the opening parenthesis, then each following line; `done` turns
 * true when the matching closing parenthesis is seen.
 */
export class CreateTableCollector {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.body = '';
    this.depth = 1;
    this.quote = null;
    this.escape = false;
    this.done = false;
  }

  feed(text) {
    for (let i = 0; i < text.length && !this.done; i++) {
      const c = text[i];
      if (this.escape) {
        this.escape = false;
      } else if (this.quote) {
        if (c === '\\' && this.quote !== '`') this.escape = true;
        else if (c === this.quote) this.quote = null; // a doubled quote reopens on the next char
      } else if (c === "'" || c === '"' || c === '`') this.quote = c;
      else if (c === '(') this.depth++;
      else if (c === ')') {
        this.depth--;
        if (this.depth === 0) {
          this.done = true;
          return;
        }
      }
      this.body += c;
    }
  }

  columns() {
    return parseCreateBody(this.body);
  }
}
