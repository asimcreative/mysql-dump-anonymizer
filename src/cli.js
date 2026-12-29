// Command line interface.

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig, ConfigError } from './config.js';
import { Keyring, needsSecret } from './strategies.js';
import { anonymizeFile } from './io.js';
import { DumpError } from './dump.js';
import { inspectDump, inspectReport, starterConfig } from './inspect.js';

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export const EXIT = { OK: 0, ERROR: 1, USAGE: 2, WARNINGS: 3 };

export const HELP = `mysql-dump-anonymizer ${VERSION}
Anonymise personal data in a mysqldump file, streaming, keeping everything else byte for byte.

Usage:
  mysql-dump-anonymizer -c anonymize.yml -o anon.sql.gz dump.sql.gz
  mysqldump shop | mysql-dump-anonymizer -c anonymize.yml > anon.sql
  mysql-dump-anonymizer --inspect dump.sql.gz
  mysql-dump-anonymizer --init dump.sql.gz > anonymize.yml

Options:
  -c, --config <file>       YAML or JSON config (required)
  -o, --output <file>       output file; .gz compresses (default: stdout)
      --gzip                compress the output even without a .gz name
      --force               overwrite an existing output file
      --secret-env <NAME>   environment variable with the HMAC secret
                            (default: secretEnv from the config, else ANON_SECRET)
      --secret-file <file>  read the HMAC secret from a file instead
      --check               process everything but write nothing (dry run)
      --strict              exit 3 on any warning, not only unsafe ones
      --json-summary        print the summary as JSON on stderr
      --inspect             list tables, row counts and columns that look personal
      --init                print a starter YAML config for this dump
  -q, --quiet               no summary on stderr (warnings are still printed)
  -h, --help                show this help
  -v, --version             show the version

Exit codes: 0 ok, 1 runtime error, 2 usage or config error,
            3 finished but some configured data may not be anonymised.
`;

const OPTIONS = {
  config: { type: 'string', short: 'c' },
  output: { type: 'string', short: 'o' },
  gzip: { type: 'boolean' },
  force: { type: 'boolean' },
  'secret-env': { type: 'string' },
  'secret-file': { type: 'string' },
  check: { type: 'boolean' },
  strict: { type: 'boolean' },
  'json-summary': { type: 'boolean' },
  inspect: { type: 'boolean' },
  init: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};

// A wrong command line. `hint: false` marks errors that --help cannot fix, such as a missing secret.
class UsageError extends Error {
  constructor(message, { hint = true } = {}) {
    super(message);
    this.hint = hint;
  }
}

export function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    throw new UsageError(err.message);
  }
  const v = parsed.values;
  if (v.help) return { help: true };
  if (v.version) return { version: true };
  if (v.inspect || v.init) {
    if (parsed.positionals.length > 1) throw new UsageError('give one input file (or - for stdin)');
    const input = parsed.positionals[0] || '-';
    if (input === '-' && process.stdin.isTTY) throw new UsageError('no input file given (use - to read stdin)');
    return { inspect: Boolean(v.inspect), init: Boolean(v.init), input };
  }
  if (!v.config) throw new UsageError('--config is required');
  if (parsed.positionals.length > 1) throw new UsageError('give one input file (or - for stdin)');
  if (v.check && v.output) throw new UsageError('--check writes nothing, do not combine it with --output');
  if (v['secret-env'] && v['secret-file']) throw new UsageError('use either --secret-env or --secret-file');
  const input = parsed.positionals[0] || '-';
  if (input === '-' && process.stdin.isTTY) throw new UsageError('no input file given (use - to read stdin)');
  return {
    config: v.config,
    input,
    output: v.check ? null : v.output || '-',
    gzip: Boolean(v.gzip),
    force: Boolean(v.force),
    secretEnv: v['secret-env'],
    secretFile: v['secret-file'],
    check: Boolean(v.check),
    strict: Boolean(v.strict),
    jsonSummary: Boolean(v['json-summary']),
    quiet: Boolean(v.quiet),
  };
}

function readSecret(opts, config, env) {
  if (opts.secretFile) {
    let text;
    try {
      text = fs.readFileSync(opts.secretFile, 'utf8');
    } catch (err) {
      throw new UsageError(`cannot read secret file ${opts.secretFile}: ${err.code || err.message}`, { hint: false });
    }
    const secret = text.split(/\r?\n/)[0].trim();
    if (!secret) throw new UsageError(`secret file ${opts.secretFile} is empty`, { hint: false });
    return { secret, source: `file ${opts.secretFile}` };
  }
  const name = opts.secretEnv || config.secretEnv;
  const secret = env[name];
  return secret ? { secret, source: `$${name}` } : { secret: null, source: `$${name}` };
}

function formatNumber(n) {
  return n.toLocaleString('en-US');
}

export function formatBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  // 1023.96 KB would print as 1024.0 KB: move up to the next unit instead.
  if (i > 0 && i < u.length - 1 && Number(v.toFixed(1)) >= 1024) {
    v /= 1024;
    i++;
  }
  return i === 0 ? `${v} B` : `${v.toFixed(1)} ${u[i]}`;
}

async function runInspect(opts, io, err) {
  let tables;
  try {
    tables = await inspectDump(opts.input);
  } catch (e) {
    err(e.code === 'ENOENT' ? `cannot open ${e.path}` : e.message);
    return EXIT.ERROR;
  }
  if (opts.inspect) io.stdout.write(inspectReport(tables));
  if (opts.inspect && opts.init) io.stdout.write('\n');
  if (opts.init) io.stdout.write(starterConfig(tables));
  return EXIT.OK;
}

export async function main(argv, io = { stdout: process.stdout, stderr: process.stderr, env: process.env }) {
  const err = (m) => io.stderr.write(`mysql-dump-anonymizer: ${m}\n`);
  let opts;
  let config;
  let keyring;
  const notes = [];
  try {
    opts = parseCli(argv);
    if (opts.help) {
      io.stdout.write(HELP);
      return EXIT.OK;
    }
    if (opts.version) {
      io.stdout.write(`${VERSION}\n`);
      return EXIT.OK;
    }
    if (opts.inspect || opts.init) return await runInspect(opts, io, err);
    config = loadConfig(opts.config);
    const { secret, source } = readSecret(opts, config, io.env || process.env);
    const specs = config.tables.flatMap((t) => [...t.columns.values()].map((c) => c.spec));
    if (!secret && specs.some(needsSecret)) {
      throw new UsageError(`the hash strategy needs a secret: set ${source} (or use --secret-file)`, { hint: false });
    }
    if (secret && secret.length < 16) notes.push(`the secret in ${source} is short; use at least 16 random characters`);
    if (!secret && specs.some((s) => !['keep', 'null', 'fixed', 'mask'].includes(s.strategy))) {
      notes.push(`no secret in ${source}: fake values are consistent within this run only`);
    }
    keyring = new Keyring(secret || undefined);
  } catch (e) {
    if (e instanceof UsageError || e instanceof ConfigError) {
      err(e.message);
      if (e instanceof UsageError && e.hint) io.stderr.write('Try --help.\n');
      return EXIT.USAGE;
    }
    throw e;
  }

  const started = Date.now();
  let summary;
  try {
    summary = await anonymizeFile({ input: opts.input, output: opts.output, gzip: opts.gzip, force: opts.force, config, keyring });
  } catch (e) {
    if (e.usage) {
      err(e.message);
      return EXIT.USAGE;
    }
    if (e instanceof DumpError) err(e.message);
    else if (e.code === 'Z_DATA_ERROR' || e.code === 'Z_BUF_ERROR') err(`input is not valid gzip data (${e.message})`);
    else err(e.code === 'ENOENT' ? `cannot open ${e.path}` : e.message);
    if (opts.output && opts.output !== '-') err(`nothing was written to ${opts.output}`);
    return EXIT.ERROR;
  }

  for (const n of notes) err(`note: ${n}`);
  const unsafe = summary.warnings.filter((w) => w.unsafe);
  const other = summary.warnings.filter((w) => !w.unsafe);
  for (const w of unsafe) err(`WARNING: ${w.message}`);
  if (!opts.quiet || opts.strict) for (const w of other) err(`warning: ${w.message}`);

  if (opts.jsonSummary) {
    io.stderr.write(JSON.stringify({ ...summary, input: opts.input, output: opts.output, seconds: (Date.now() - started) / 1000 }, null, 2) + '\n');
  } else if (!opts.quiet) {
    const lines = [
      `${opts.check ? 'checked' : 'anonymised'} ${opts.input === '-' ? 'stdin' : opts.input} (${formatBytes(summary.bytes)} of SQL)` +
        (opts.output === null ? ', nothing written' : ` -> ${opts.output === '-' ? 'stdout' : opts.output}`),
    ];
    for (const t of summary.tables) lines.push(`  ${t.table}: ${formatNumber(t.rows)} rows, ${formatNumber(t.changed)} values replaced`);
    if (summary.tables.length === 0) lines.push('  no configured table had rows in this dump');
    lines.push(`done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    io.stderr.write(lines.join('\n') + '\n');
  }

  if (unsafe.length > 0 || (opts.strict && other.length > 0)) return EXIT.WARNINGS;
  return EXIT.OK;
}
