// The streaming dump rewriter.
//
// Input is consumed as byte strings (latin1) in arbitrary chunks. Lines are
// copied through untouched unless they start an INSERT/REPLACE into a
// configured table; inside those statements only the configured values
// are replaced. CREATE TABLE and USE statements are read (never changed) to
// learn column names and the current database.

import { parseValue } from './sqlvalue.js';
import { makeTransformer } from './strategies.js';
import { findTable } from './config.js';
import { splitTableRef, unquoteIdent, splitTopLevel, CreateTableCollector, TABLE_REF } from './schema.js';

const HEAD_MAX = 64 * 1024;
const INSERT_RE = new RegExp(
  `^(?:INSERT(?:\\s+(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY))?(?:\\s+IGNORE)?|REPLACE(?:\\s+(?:LOW_PRIORITY|DELAYED))?)\\s+INTO\\s+(${TABLE_REF})(?=[\\s(])`,
  'i',
);
const CREATE_RE = new RegExp(`^CREATE\\s+(?:TEMPORARY\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${TABLE_REF})\\s*\\(`, 'i');
const USE_RE = /^USE\s+(`(?:[^`]|``)+`|[A-Za-z0-9_$]+)\s*;/i;
const MAYBE_STATEMENT = 'IiRrCcUu'; // first letters of INSERT, REPLACE, CREATE, USE

export class DumpError extends Error {}

function isSpace(c) {
  return c === ' ' || c === '\n' || c === '\r' || c === '\t';
}

function isLetter(c) {
  return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

function tableKey(db, table) {
  return `${(db || '').toLowerCase()}\0${table.toLowerCase()}`;
}

function display(db, table) {
  return db ? `${db}.${table}` : table;
}

/** State machine for one INSERT statement into a configured table. */
class InsertMachine {
  constructor(proc, tcfg, db, table) {
    this.p = proc;
    this.tcfg = tcfg;
    this.db = db;
    this.table = table;
    this.name = display(db, table);
    this.state = 'afterTable';
    this.ended = false;

    this.cols = null;
    this.colsText = '';
    this.colsQuote = false;
    this.kw = '';
    this.targets = null;
    this.colIndex = 0;

    this.capture = false;
    this.val = '';
    this.quote = null;
    this.qend = false;
    this.esc = false;
    this.depth = 0;

    this.skipQuote = null;
    this.skipEsc = false;
    this.tail = false; // skipping the text after the VALUES list
  }

  startSkip(reason) {
    if (reason) this.p.warn(`skip:${this.name}:${reason}`, `table ${this.name}: ${reason}; statement left unchanged`, true);
    this.state = 'skip';
  }

  resolveColumns() {
    let cols = this.cols;
    if (!cols) {
      const schema = this.p.schemas.get(tableKey(this.db, this.table)) || this.p.schemas.get(tableKey(null, this.table));
      if (schema) cols = schema.filter((c) => !c.computed).map((c) => c.name);
      else if (this.tcfg.columnOrder) cols = this.tcfg.columnOrder;
    }
    if (!cols) {
      this.startSkip('no CREATE TABLE before its INSERTs, no column list and no columnOrder in the config, so columns are unknown');
      return;
    }
    this.cols = cols;
    this.targets = this.p.targetsFor(this.tcfg, this.name, cols);
    this.state = 'between';
  }

  feed(s, i, out) {
    const n = s.length;
    while (i < n && !this.ended) {
      const c = s[i];
      switch (this.state) {
        case 'afterTable':
        case 'afterCols':
          if (isSpace(c)) {
            out.push(c);
            i++;
          } else if (c === '(' && this.state === 'afterTable') {
            out.push(c);
            i++;
            this.state = 'cols';
          } else if (isLetter(c)) {
            this.kw = '';
            this.state = 'keyword';
          } else {
            this.startSkip(`unexpected "${c}" after the table name`);
          }
          break;

        case 'cols':
          out.push(c);
          i++;
          if (c === '`') this.colsQuote = !this.colsQuote;
          else if (c === ')' && !this.colsQuote) {
            this.cols = splitTopLevel(this.colsText).map(unquoteIdent);
            this.state = 'afterCols';
            break;
          }
          this.colsText += c;
          break;

        case 'keyword':
          if (isLetter(c)) {
            this.kw += c;
            out.push(c);
            i++;
          } else {
            const k = this.kw.toUpperCase();
            if (k === 'VALUES' || k === 'VALUE') this.resolveColumns();
            else this.startSkip(`INSERT ... ${k} is not supported`);
          }
          break;

        case 'between':
          if (c === '(') {
            out.push(c);
            i++;
            this.colIndex = 0;
            this.state = 'valueStart';
          } else if (c === ',' || isSpace(c)) {
            out.push(c);
            i++;
          } else if (c === ';') {
            out.push(c);
            i++;
            this.ended = true;
          } else {
            // ON DUPLICATE KEY UPDATE ...: copy the rest of the statement.
            this.tail = true;
            this.startSkip(null);
          }
          break;

        case 'valueStart':
          if (isSpace(c)) {
            out.push(c);
            i++;
            break;
          }
          this.capture = this.targets[this.colIndex] !== undefined;
          this.val = '';
          this.quote = null;
          this.qend = false;
          this.esc = false;
          this.depth = 0;
          this.state = 'value';
          break;

        case 'value':
          i = this.feedValue(s, i, out);
          break;

        case 'skip':
          i = this.feedSkip(s, i, out);
          break;

        default:
          throw new DumpError(`internal error: unknown state ${this.state}`);
      }
    }
    return i;
  }

  feedValue(s, i, out) {
    const n = s.length;
    const start = i;
    const emit = (a, b) => {
      if (b > a) {
        if (this.capture) this.val += s.slice(a, b);
        else out.push(s.slice(a, b));
      }
    };
    while (i < n) {
      if (this.esc) {
        this.esc = false;
        i++;
        continue;
      }
      if (this.qend) {
        // The previous char was a closing quote. A second quote right after
        // it is an escaped quote ('it''s') and the string continues.
        this.qend = false;
        if (s[i] === this.quote) {
          i++;
          continue;
        }
        this.quote = null;
      }
      if (this.quote) {
        const q = this.quote.charCodeAt(0);
        let j = i;
        while (j < n) {
          const ch = s.charCodeAt(j);
          if (ch === 92 || ch === q) break;
          j++;
        }
        if (j >= n) {
          i = n;
          break;
        }
        if (s.charCodeAt(j) === 92) this.esc = true;
        else this.qend = true;
        i = j + 1;
        continue;
      }
      const ch = s[i];
      if (ch === "'" || ch === '"') {
        this.quote = ch;
        i++;
      } else if (ch === '(') {
        this.depth++;
        i++;
      } else if (ch === ')' && this.depth > 0) {
        this.depth--;
        i++;
      } else if (ch === ')') {
        emit(start, i);
        this.finishValue(out);
        out.push(')');
        this.endRow();
        this.state = 'between';
        return i + 1;
      } else if (ch === ',' && this.depth === 0) {
        emit(start, i);
        this.finishValue(out);
        out.push(',');
        this.colIndex++;
        this.state = 'valueStart';
        return i + 1;
      } else {
        i++;
      }
    }
    emit(start, i);
    return i;
  }

  finishValue(out) {
    if (!this.capture) return;
    const raw = this.val;
    const trailing = /\s*$/.exec(raw)[0];
    const core = raw.slice(0, raw.length - trailing.length);
    const value = parseValue(core);
    const replacement = this.targets[this.colIndex](value);
    if (replacement === null && (value.kind === 'expr' || value.kind === 'bit')) {
      const column = this.cols[this.colIndex];
      this.p.warn(
        `literal:${this.name}:${column}`,
        `table ${this.name}: column "${column}" holds a value that is not a plain string or number (such as a function call or a bit literal); it was left unchanged, use the null or fixed strategy`,
        true,
      );
    }
    if (replacement !== null && replacement !== core) {
      this.p.count(this.name, 'changed');
      out.push(replacement + trailing);
    } else {
      out.push(raw);
    }
    this.val = '';
  }

  endRow() {
    this.p.count(this.name, 'rows');
    const values = this.colIndex + 1;
    if (values !== this.cols.length) {
      this.p.warn(
        `count:${this.name}`,
        `table ${this.name}: a row has ${values} values but ${this.cols.length} columns are known; values were mapped by position, check the output`,
        true,
      );
    }
  }

  feedSkip(s, i, out) {
    const start = i;
    const n = s.length;
    while (i < n) {
      const ch = s[i];
      if (this.skipEsc) this.skipEsc = false;
      else if (this.skipQuote) {
        if (ch === '\\' && this.skipQuote !== '`') this.skipEsc = true;
        else if (ch === this.skipQuote) this.skipQuote = null;
      } else if (ch === "'" || ch === '"' || ch === '`') {
        this.skipQuote = ch;
        if (this.tail && ch !== '`') {
          this.p.warn(`tail:${this.name}`, `table ${this.name}: the text after the VALUES list (ON DUPLICATE KEY UPDATE) has a string literal; it is copied unchanged, so check it for personal data`, true);
        }
      } else if (ch === ';') {
        out.push(s.slice(start, i + 1));
        this.ended = true;
        return i + 1;
      }
      i++;
    }
    out.push(s.slice(start, i));
    return i;
  }
}

export class DumpProcessor {
  /**
   * @param {object} config   validated config (see config.js)
   * @param {Keyring} keyring HMAC key holder (see strategies.js)
   */
  constructor(config, keyring) {
    this.config = config;
    this.keyring = keyring;
    this.mode = 'head';
    this.head = '';
    this.db = null;
    this.schemas = new Map(); // tableKey -> columns
    this.schemaNames = new Map(); // tableKey -> table name as written in the dump
    this.collector = null;
    this.insert = null;
    this.out = [];
    this.offset = 0;

    this.transformerCache = new Map(); // spec object -> transformer
    this.targetCache = new Map(); // "table\0cols" -> targets array
    this.tableStats = new Map(); // display name -> { rows, changed }
    this.seenConfigs = new Set();
    this.warnings = [];
    this.warned = new Set();
  }

  warn(key, message, unsafe = false) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.warnings.push({ message, unsafe });
  }

  count(name, field) {
    let s = this.tableStats.get(name);
    if (!s) this.tableStats.set(name, (s = { rows: 0, changed: 0 }));
    s[field]++;
  }

  targetsFor(tcfg, name, cols) {
    const key = `${name}\0${cols.join('\0')}`;
    let targets = this.targetCache.get(key);
    if (targets) return targets;
    targets = cols.map((col) => {
      const entry = tcfg.columns.get(col.toLowerCase());
      if (!entry || entry.spec.strategy === 'keep') return undefined;
      let t = this.transformerCache.get(entry.spec);
      if (!t) this.transformerCache.set(entry.spec, (t = makeTransformer(entry.spec, this.keyring)));
      return t;
    });
    const known = new Set(cols.map((c) => c.toLowerCase()));
    for (const [lower, entry] of tcfg.columns) {
      if (!known.has(lower)) {
        this.warn(
          `missing:${name}:${lower}`,
          `table ${name}: configured column "${entry.name}" does not exist (columns: ${cols.join(', ')})`,
          true,
        );
      }
    }
    this.targetCache.set(key, targets);
    return targets;
  }

  /** Processes a chunk (latin1 string) and returns the output produced so far. */
  push(s) {
    let i = 0;
    const n = s.length;
    while (i < n) {
      switch (this.mode) {
        case 'pass': {
          const nl = s.indexOf('\n', i);
          if (nl === -1) {
            this.out.push(i === 0 ? s : s.slice(i));
            i = n;
          } else {
            this.out.push(s.slice(i, nl + 1));
            i = nl + 1;
            this.mode = 'head';
          }
          break;
        }
        case 'head':
          i = this.feedHead(s, i);
          break;
        case 'schema':
          i = this.feedSchema(s, i);
          break;
        case 'insert':
          i = this.insert.feed(s, i, this.out);
          if (this.insert.ended) {
            this.insert = null;
            this.mode = 'pass';
          }
          break;
        default:
          throw new DumpError(`internal error: unknown mode ${this.mode}`);
      }
    }
    this.offset += n;
    return this.flush();
  }

  flush() {
    if (this.out.length === 0) return '';
    const s = this.out.length === 1 ? this.out[0] : this.out.join('');
    this.out = [];
    return s;
  }

  feedHead(s, i) {
    if (this.head === '' && !MAYBE_STATEMENT.includes(s[i])) {
      this.mode = 'pass';
      return i;
    }
    const nl = s.indexOf('\n', i);
    const end = nl === -1 ? s.length : nl + 1;
    const take = Math.min(end, i + (HEAD_MAX - this.head.length));
    this.head += s.slice(i, take);
    const complete = this.head.endsWith('\n') || this.head.length >= HEAD_MAX;
    this.decide(complete);
    return take;
  }

  emitRestOfLine(text) {
    if (text) this.out.push(text);
    this.mode = text.endsWith('\n') ? 'head' : 'pass';
  }

  /** Decides what the buffered start of a line is. Returns false to wait for more. */
  decide(complete) {
    const h = this.head;
    let m = INSERT_RE.exec(h);
    if (m) {
      this.head = '';
      const ref = splitTableRef(m[1]);
      const db = ref.db !== null ? ref.db : this.db;
      const tcfg = findTable(this.config, db, ref.table);
      if (!tcfg) {
        this.emitRestOfLine(h);
        return true;
      }
      this.seenConfigs.add(tcfg);
      this.out.push(m[0]);
      this.insert = new InsertMachine(this, tcfg, db, ref.table);
      const rest = h.slice(m[0].length);
      const j = this.insert.feed(rest, 0, this.out);
      if (this.insert.ended) {
        this.insert = null;
        this.emitRestOfLine(rest.slice(j));
      } else {
        this.mode = 'insert';
      }
      return true;
    }
    if (!complete) {
      this.mode = 'head';
      return false;
    }
    this.head = '';
    m = CREATE_RE.exec(h);
    if (m) {
      const ref = splitTableRef(m[1]);
      this.collector = new CreateTableCollector(ref.db !== null ? ref.db : this.db, ref.table);
      this.collector.feed(h.slice(m[0].length));
      this.out.push(h);
      if (h.endsWith('\n') && this.collector.done) this.finishCreate();
      else this.mode = 'schema';
      if (this.collector === null) this.mode = 'head';
      return true;
    }
    m = USE_RE.exec(h);
    if (m) this.db = unquoteIdent(m[1]);
    this.emitRestOfLine(h);
    return true;
  }

  feedSchema(s, i) {
    const nl = s.indexOf('\n', i);
    const end = nl === -1 ? s.length : nl + 1;
    const piece = s.slice(i, end);
    if (!this.collector.done) this.collector.feed(piece);
    this.out.push(piece);
    if (nl !== -1 && this.collector.done) {
      this.finishCreate();
      this.mode = 'head';
    }
    return end;
  }

  finishCreate() {
    const c = this.collector;
    this.schemas.set(tableKey(c.db, c.table), c.columns());
    this.schemaNames.set(tableKey(c.db, c.table), display(c.db, c.table));
    this.collector = null;
  }

  /** Flushes the last partial line. Throws DumpError on a truncated INSERT. */
  end() {
    if (this.mode === 'head' && this.head !== '') this.decide(true);
    if (this.mode === 'insert') {
      throw new DumpError(`input ended inside an INSERT for table ${this.insert.name} (truncated dump?)`);
    }
    if (this.mode === 'schema' && this.collector && !this.collector.done) {
      this.warn(`create:${this.collector.table}`, `CREATE TABLE ${this.collector.table} is not terminated`, false);
    }
    for (const t of this.config.tables) {
      if (!this.seenConfigs.has(t)) this.warn(`unseen:${t.name}`, `no INSERT found for configured table "${t.name}"`, false);
    }
    return this.flush();
  }

  summary() {
    let rows = 0;
    let changed = 0;
    const tables = [];
    for (const [table, s] of this.tableStats) {
      rows += s.rows;
      changed += s.changed;
      tables.push({ table, rows: s.rows, changed: s.changed });
    }
    return { bytes: this.offset, rows, changed, tables, warnings: this.warnings };
  }
}

/** Convenience: process a whole Buffer at once (used by tests). */
export function anonymizeBuffer(buf, config, keyring) {
  const p = new DumpProcessor(config, keyring);
  const out = p.push(buf.toString('latin1')) + p.end();
  return { output: Buffer.from(out, 'latin1'), summary: p.summary() };
}
