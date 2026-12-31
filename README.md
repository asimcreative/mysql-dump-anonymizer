# MySQL Dump Anonymizer: anonymise personal data in mysqldump files for staging

MySQL Dump Anonymizer is a free, open-source command-line tool for developers and DevOps teams that replaces personal data (names, emails, phone numbers, Pakistani CNICs, passwords) in a MySQL or MariaDB dump with consistent fake values and leaves every other byte exactly as it was. Built by [Muhammad Asim Saleem](https://www.asimsaleem.dev).

```bash
npm install -g @asimcreative/mysql-dump-anonymizer
```

[![CI](https://github.com/asimcreative/mysql-dump-anonymizer/actions/workflows/ci.yml/badge.svg)](https://github.com/asimcreative/mysql-dump-anonymizer/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/@asimcreative/mysql-dump-anonymizer.svg)](https://www.npmjs.com/package/@asimcreative/mysql-dump-anonymizer) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) ![Node 20+](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white) ![Zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen) ![MySQL | MariaDB](https://img.shields.io/badge/MySQL%20%7C%20MariaDB-mysqldump-00758F?logo=mysql&logoColor=white)

## Features

Give developers a realistic database without handing them your customers: a streaming, zero-dependency CLI that rewrites personal data in a mysqldump file and leaves everything else untouched.

- **Streams** plain or `.gz` dumps of any size in constant memory, also from a pipe (`mysqldump ... | mysql-dump-anonymizer ...`). One INSERT line of hundreds of megabytes is fine.
- **Real SQL parsing** of extended (multi-row) INSERTs: quoted strings with every mysqldump escape (`\'`, `''`, `\\`, `\n`, `\0`, `\Z`...), `NULL` versus `'NULL'`, numbers, `_binary '...'`, `0x...` hex, and values that contain `),(`, `;` or `VALUES (`.
- **Byte for byte**: schema, comments, `SET` statements, untouched tables and untouched columns come out identical, including invalid UTF-8 and raw binary. Only the configured values change.
- **Strategies**: fake `name` / `first_name` / `last_name`, `email` on `example.com`, `phone` (shape preserving or Pakistani `03XX-XXXXXXX` / `+923...`), `cnic` (`XXXXX-XXXXXXX-X`), `hash` (HMAC-SHA256 with your secret), `mask`, `null`, `fixed` and `keep`.
- **Referential consistency**: the same input always becomes the same fake value (keyed by your secret), so `users.email` and `orders.customer_email` still match after anonymisation, across tables and across runs.
- **Never modifies the schema** and fails loudly instead of guessing: a truncated dump, a column name typo or a table whose columns cannot be identified is reported, with a non-zero exit code.
- **YAML or JSON config**, table wildcards (`wp_*users`) and database-qualified names (`shop.users`).

Requires Node.js 20 or newer, nothing else.

Read [Limitations](#limitations) before you hand a dump to anyone: this is pseudonymisation of the columns you configure, not a guarantee that the dump holds no personal data.

---

## Contents

- [Features](#features)
- [Install](#install)
- [Quick start](#quick-start)
- [Sample output](#sample-output)
- [Configuration](#configuration)
- [Strategies](#strategies)
- [Options](#options)
- [Recipes](#recipes)
- [Exit codes](#exit-codes)
- [How it works](#how-it-works)
- [Limitations](#limitations)
- [Security notes](#security-notes)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Development](#development)
- [License](#license)

## Install

Install the `mysql-dump-anonymizer` command globally:

```bash
npm install -g @asimcreative/mysql-dump-anonymizer
mysql-dump-anonymizer --help
```

Or run it once without installing:

```bash
npx @asimcreative/mysql-dump-anonymizer --init dump.sql > anonymize.yml
ANON_SECRET="a-long-random-secret" npx @asimcreative/mysql-dump-anonymizer -c anonymize.yml -o anon.sql dump.sql
```

From a clone:

```bash
git clone https://github.com/asimcreative/mysql-dump-anonymizer.git
cd mysql-dump-anonymizer
node bin/mysql-dump-anonymizer.js --help

# or put it on your PATH
npm install -g .
```

## Quick start

```bash
# 1. See what is in the dump and get a starter config
mysql-dump-anonymizer --inspect shop.sql.gz
mysql-dump-anonymizer --init shop.sql.gz > anonymize.yml   # then review and edit
#    (or start from examples/anonymize.example.yml)

# 2. A secret makes fake values repeatable and is required for "hash"
export ANON_SECRET="$(openssl rand -hex 32)"      # keep it somewhere safe

# 3. Rewrite the dump
mysql-dump-anonymizer -c anonymize.yml -o shop-anon.sql.gz shop.sql.gz

# Or straight from the server, without a plain-text copy on disk
mysqldump --single-transaction shop | mysql-dump-anonymizer -c anonymize.yml -o shop-anon.sql.gz
```

## Sample output

`--inspect` lists every table with its row count and flags columns whose **names** look personal (it does not read the values):

```console
$ mysql-dump-anonymizer --inspect test/fixtures/shop.sql
users (6 rows)
  id
  name    <- looks personal, suggest: name
  email    <- looks personal, suggest: email
  phone    <- looks personal, suggest: phone
  cnic    <- looks personal, suggest: cnic
  password    <- looks personal, suggest: { strategy: fixed, value: "CHANGE-ME" }
  bio
  balance
  created_at
orders (3 rows)
  id
  user_id
  customer_email    <- looks personal, suggest: email
  shipping_phone    <- looks personal, suggest: phone
  ip    <- looks personal, suggest: null
  notes
  total
products (2 rows)
  id
  title
  payload
```

`--init` prints the same suggestions as a YAML config to start from. Note that it missed `users.bio`: free-text columns need a human decision.

Anonymising with `test/fixtures/shop.yml` (this run used the secret `readme-demo-secret`):

```console
$ export ANON_TEST_SECRET=readme-demo-secret
$ mysql-dump-anonymizer -c test/fixtures/shop.yml -o anon.sql test/fixtures/shop.sql
anonymised test/fixtures/shop.sql (4.4 KB of SQL) -> anon.sql
  users: 6 rows, 31 values replaced
  orders: 3 rows, 8 values replaced
done in 0.1 s
```

Before (first row, wrapped):

```sql
INSERT INTO `users` VALUES (1,'Ayesha Khan','ayesha.khan@gmail.com','0300-1234567',
'35202-1234567-2','$2y$10$abcdefghijklmnopqrstuuJ0Zr1xV6uWq0d2q9y3Qy2m0e7Ykq8m6',
'Lahore based designer. Loves \'quotes\' and \"double quotes\".',1500.00,'2026-01-05 10:00:00'),...
```

After:

```sql
INSERT INTO `users` VALUES (1,'Nimra Rasheed','omer.baig.cc346cd0ff@example.com','0302-1697131',
'16819-8152088-2','$2y$10$anonymisedanonymisedanonymisedanonymisedanonymi',
'L********************************************************.',1500.00,'2026-01-05 10:00:00'),...
```

`id`, `balance` and `created_at` are untouched; every other line of the dump is identical. The same address in `orders.customer_email` (even written as `AYESHA.KHAN@GMAIL.COM`) becomes `omer.baig.cc346cd0ff@example.com` too. Exact fake values depend on your secret.

## Configuration

YAML (`.yml` / `.yaml`) or JSON (`.json`). A full commented example is in [`examples/anonymize.example.yml`](examples/anonymize.example.yml); ready-made configs for [Laravel](examples/laravel.yml) and [WordPress](examples/wordpress.yml) are included.

```yaml
secretEnv: ANON_SECRET        # env var with the HMAC secret (default ANON_SECRET)
locale: pk                    # default for name/email fakes: en or pk

tables:
  users:                      # table name, case-insensitive
    columns:
      name: name              # short form: just the strategy
      email: email
      phone: { strategy: phone, format: pk }
      cnic: { strategy: cnic, keepGender: true }
      password: { strategy: fixed, value: "$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi" }
      remember_token: null    # YAML null = the null strategy

  "wp_*users":                # * matches anything (prefixes, multisite)
    columns:
      user_email: email

  shop.customers:             # only `customers` in database `shop` (USE statements)
    columns:
      email: email

  subscribers:
    columnOrder: [id, email, created_at]   # for dumps made with --no-create-info
    columns:
      email: { strategy: email, style: hash }
```

| Key | Description |
| --- | --- |
| `secretEnv` | Name of the environment variable that holds the secret. Default `ANON_SECRET`. |
| `locale` | Default `locale` for `name`, `first_name`, `last_name` and `email`: `en` (default) or `pk`. |
| `tables.<pattern>` | Table name, `*` wildcard, or `database.table`. First matching pattern wins. |
| `tables.<pattern>.columns` | Column name -> strategy. Unlisted columns are copied as they are. |
| `tables.<pattern>.columnOrder` | Column order to use when the dump has neither a `CREATE TABLE` nor column lists in its INSERTs. |

The YAML reader is a deliberate subset (mappings, lists, quoted strings, comments, flow `{...}` / `[...]`); anchors, tags and multi-line `|` / `>` strings are rejected with a line number. Use JSON if you prefer.

## Strategies

Rules shared by all strategies: **`NULL` stays `NULL`**, **empty strings stay empty** (there is nothing to hide, and it keeps `NOT NULL DEFAULT ''` semantics), and the output keeps the literal's form (`_binary '...'` stays binary, `0x...` stays hex, unquoted numbers stay unquoted when the result is numeric).

| Strategy | Options (defaults) | Result |
| --- | --- | --- |
| `keep` | | Value unchanged (documents intent). |
| `null` | | `NULL`. |
| `fixed` | `value` (required): string, number, boolean or null | That value for every non-NULL row. |
| `mask` | `keepStart: 1`, `keepEnd: 1`, `char: "*"`, `keepDomain: false` | `M******d`; with `keepDomain`, `a****a@company.pk`. Counts characters, not bytes, so Urdu and emoji are safe. |
| `hash` | `length: 16` (1-64), `prefix: ""`, `numeric: false` | Hex HMAC-SHA256 of the value with your secret. `numeric: true` gives `length` digits (default 9) for integer columns. **Requires a secret.** |
| `name` | `locale` | `Ayesha Malik` / `Jennifer Clark`. |
| `first_name`, `last_name` | `locale` | One part of a name. |
| `email` | `domain: example.com`, `style: name`, `locale` | `ayesha.malik.3f9a1c2b7d@example.com`, or `user.<16 hex>@example.com` with `style: hash`. Case and surrounding spaces of the input are ignored, so `Ali@X.com` and `ali@x.com` map to the same fake. |
| `phone` | `format: preserve`, `separator: "-"`, `keepPrefix: 0` | `preserve` keeps the shape and replaces every digit (`+92 (300) 123-4567` becomes something like `+47 (812) 905-3316`; `keepPrefix: 3` keeps the first 3 digits). `pk` -> `03XX-XXXXXXX` (`separator: ""` for `03XXXXXXXXX`), `pk-intl` -> `+923XXXXXXXXX`. For `pk` formats, `0300-1234567`, `+923001234567`, `00923001234567` and `+92 (0)300 1234567` are the same number and get the same fake. |
| `cnic` | `dashes: auto`, `keepGender: false` | Fake Pakistani CNIC `XXXXX-XXXXXXX-X` (first digit 1-7, a real region code). `auto` follows the input's dashes. `keepGender` keeps the parity of the last digit (odd/even), which CNIC uses for gender. |

The fake values are **not** checked against real people: a fake CNIC or phone number can belong to someone. They are random-looking, valid-shaped values for testing, nothing more.

Collisions: `email` adds 10 hex characters (40 bits) of the HMAC to the name, so unique email columns stay unique in practice (the test suite checks thousands of distinct addresses); use `style: hash` (64 bits) for very large tables. A short `hash` `length` or `numeric` hash can collide on `UNIQUE` columns: keep them long for keys.

## Options

```text
mysql-dump-anonymizer -c <config> [-o <output>] [input | -]
```

| Option | Description |
| --- | --- |
| `-c, --config <file>` | YAML or JSON config. Required. |
| `-o, --output <file>` | Output file. A `.gz` name compresses. Default: stdout. Written to a temporary file and renamed when complete, mode `0600`. |
| `--gzip` | Compress the output even when writing to stdout or a name without `.gz`. |
| `--force` | Overwrite an existing output file. |
| `--secret-env <NAME>` | Read the secret from this variable instead of `secretEnv`. |
| `--secret-file <file>` | Read the secret from the first line of a file. |
| `--check` | Dry run: parse and anonymise everything, write nothing, report the counts and warnings. |
| `--strict` | Exit `3` on any warning, including configured tables that never appear. |
| `--json-summary` | Summary as JSON on stderr. |
| `--inspect` | No config needed: list tables, row counts and columns whose names look personal. |
| `--init` | No config needed: print a starter YAML config with suggested strategies. |
| `-q, --quiet` | No summary (warnings that may leave data un-anonymised are still printed). |
| `-h, --help`, `-v, --version` | |

The input is a file path or `-` for stdin. Gzip input is detected from the data itself, so the name does not matter.

## Recipes

**Nightly anonymised copy for staging (cron)**:

```bash
#!/usr/bin/env bash
# /usr/local/bin/staging-dump.sh
set -euo pipefail
export ANON_SECRET="$(cat /etc/anonymizer/secret)"       # chmod 600, owned by the cron user
out=/srv/dumps/shop-anon-$(date +%F).sql.gz
mysqldump --defaults-extra-file=/etc/anonymizer/my.cnf --single-transaction --quick shop \
  | mysql-dump-anonymizer -q -c /etc/anonymizer/shop.yml -o "$out"
find /srv/dumps -name 'shop-anon-*.sql.gz' -mtime +7 -delete
```

```cron
15 3 * * * /usr/local/bin/staging-dump.sh >> /var/log/staging-dump.log 2>&1
```

`set -o pipefail` makes the job fail when either `mysqldump` or the anonymiser fails; the output file only appears when the whole run succeeded.

**Load it into staging**:

```bash
gunzip -c shop-anon.sql.gz | mysql staging_shop
```

**Check a config before the first real run** (counts and warnings, no output):

```bash
mysql-dump-anonymizer -c anonymize.yml --check --strict prod.sql.gz
```

**Use with an existing backup tool**, for example the compressed files from [mysql-backup-rotate](https://github.com/asimcreative/mysql-backup-rotate):

```bash
mysql-dump-anonymizer -c anonymize.yml -o /tmp/shop-anon.sql.gz /var/backups/mysql/shop-2026-12-16.sql.gz
```

**Same fake values on every run** (for example to keep links between two separately anonymised databases): use the same secret every time. Rotate it when you want a fresh mapping.

**Docker / CI** (secret from the CI secret store):

```bash
docker run --rm -e ANON_SECRET -v "$PWD:/w" -w /w node:22-alpine \
  node /w/mysql-dump-anonymizer/bin/mysql-dump-anonymizer.js -c anonymize.yml -o anon.sql.gz prod.sql.gz
```

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Done, no warnings that affect anonymisation. |
| `1` | Runtime error: unreadable input, invalid gzip, truncated dump (input ended inside an INSERT). No output file is left behind. |
| `2` | Usage or config error: unknown option, invalid config, unknown strategy, missing secret for `hash`, output exists. |
| `3` | Output written, **but some configured data may not be anonymised**: a configured column does not exist, a table's columns could not be identified, a row had an unexpected number of values, a value is a function call or bit literal that cannot be faked, or an unsupported INSERT form. With `--strict`, also any other warning. |

Treat `3` as a failure in automation: the reason is on stderr.

## How it works

1. The input is read as raw bytes (decoded as latin1, one character per byte), so nothing is re-encoded on the way through.
2. Each line is copied as is unless it starts a statement the tool needs: `CREATE TABLE` (read to learn column names; copied unchanged), `USE` (current database), or `INSERT` / `REPLACE` into a configured table.
3. Inside those statements a small state machine walks the tuples: quotes, backslash escapes, doubled quotes, nested parentheses. Values of configured columns are collected, decoded, replaced and re-escaped the way mysqldump escapes them; everything else is emitted unchanged.
4. Columns are mapped by the INSERT's own column list when there is one (phpMyAdmin, `--complete-insert`), otherwise by the `CREATE TABLE` that precedes it, skipping virtual/stored computed columns, which mysqldump leaves out of the data.

Supported: mysqldump (MySQL 5.7/8.x, MariaDB), phpMyAdmin and Adminer SQL exports, `--extended-insert` and `--skip-extended-insert`, `INSERT IGNORE`, `REPLACE`, `ON DUPLICATE KEY UPDATE` tails, multi-line INSERTs, CRLF line endings, several databases in one dump.

Not supported (left unchanged and reported): `INSERT ... SET` and `INSERT ... SELECT`. Dumps written with `NO_BACKSLASH_ESCAPES` active are not supported. Data inside `LOAD DATA` files (`mysqldump --tab`) is not touched: dump to SQL instead.

## Limitations

- **Pseudonymisation, not anonymisation.** Configured values are replaced by fakes derived from the original with your secret (HMAC). Anyone who has the secret and a list of candidate values can recompute the fakes and re-identify rows, and the same person keeps the same fake across tables and runs. In data protection terms (for example GDPR) that is pseudonymised data, which is still personal data. Without a secret the per-run key is thrown away, which makes the mapping much harder to reverse, but the other limits below still apply.
- **Unconfigured columns pass through unchanged.** Only the tables and columns in your config are rewritten. A new column, a new table, or a table you forgot is copied as is. Use `--inspect` / `--init` to list what is in the dump, and review the config whenever the schema changes.
- **Free text and JSON are not scanned.** A configured column is replaced as a whole, but personal data inside unconfigured free-text or JSON columns (`notes`, `meta`, `wp_options`, `wp_postmeta`, `payload`, log and session tables, serialized PHP) is not found or rewritten. Use `null` or `fixed` for those columns, or leave the table out of the dump.
- **Combinations can still identify people.** Untouched columns such as birth date, postcode, city, gender or timestamps can single out a person together, even when names and emails are fake.
- **Only SQL dumps.** Binary logs, `--tab` data files and backups in other formats are not handled; see [How it works](#how-it-works) for the supported INSERT forms.

## Security notes

- **The secret is the key to the mapping.** With it, anyone holding a list of candidate emails or phone numbers can recompute their fakes and re-identify rows. Keep it out of the repository and away from the people who get the anonymised dump; create one with `openssl rand -hex 32`. It is never printed, logged or written to the output.
- **Without a secret**, a random per-run key is used: fakes are consistent inside the run and unlinkable afterwards. The `hash` strategy refuses to run without a secret on purpose.
- **Anonymisation is only as good as the config.** Free-text columns (`notes`, `bio`, `address`, JSON blobs, `wp_options`, log tables, sessions, `failed_jobs` payloads) often contain personal data too. Review every table, prefer `null` / `fixed` for columns you do not need, and test with `--check --strict`.
- `mask` keeps part of the value (first/last characters, optionally the email domain). It is for readability, not for strong anonymisation.
- Unchanged columns are copied exactly, including combinations that may identify people (birth date + city + gender). Consider `fixed` for them.
- The output file is created with mode `0600` and only appears after a complete, successful run. Real dumps are excluded by `.gitignore`.
- The tool makes no network connections.

## Troubleshooting

**`configured column "x" does not exist`** (exit 3): a typo, or the column was renamed. The message lists the table's actual columns.

**`no CREATE TABLE before its INSERTs ... columns are unknown`** (exit 3): the dump was made with `--no-create-info` or split into data-only files. Add `columnOrder: [...]` for that table, or dump with `--complete-insert`.

**`a row has N values but M columns are known`** (exit 3): the dump's `CREATE TABLE` does not match its data (hand-edited dump, or the table was altered between structure and data dumps). Dump with `--complete-insert`.

**`column "x" holds a value that is not a plain string or number`** (exit 3): the dump has a function call or a bit literal (`b'101'`) there, for example `ST_GeomFromText(...)`. There is no sensible fake for it, so it was left unchanged. Use `null` or `fixed` for that column.

**`input ended inside an INSERT`** (exit 1): the dump is truncated (disk full, killed `mysqldump`). A complete mysqldump ends with `-- Dump completed on ...`.

**`the hash strategy needs a secret`** (exit 2): export the variable named in `secretEnv` (default `ANON_SECRET`) or use `--secret-file`.

**`no INSERT found for configured table`**: just a notice; the table is empty or not in this dump. `--strict` turns it into exit 3.

**Import fails with "Data too long" or "Incorrect integer value"**: a strategy produced a value that does not fit the column, for example a `pk` phone with a dash in a `BIGINT` column (use `separator: ""`), a fake name longer than a `VARCHAR(10)` (use `mask` or `fixed`), or a numeric `hash` longer than an `INT` (lower `length`).

## FAQ

### Is MySQL Dump Anonymizer free?

Yes. It is open source under the MIT licence, has zero npm dependencies and only needs Node.js 20 or newer.

### Does it work with MariaDB and phpMyAdmin exports?

Yes. It reads dumps from mysqldump (MySQL 5.7/8.x and MariaDB) as well as phpMyAdmin and Adminer SQL exports, with extended or single-row INSERTs, plain or `.gz`. CI runs an integration test against MySQL 8.0, MySQL 8.4 and MariaDB 11.4.

### Will relations between tables still match after anonymising?

Yes, as long as you use the same secret. The same input value always becomes the same fake value, so `users.email` and `orders.customer_email` still match across tables and across runs.

### Can it handle large dumps?

Yes. It streams plain or gzip input in constant memory, also from a pipe (`mysqldump ... | mysql-dump-anonymizer ...`), and a single INSERT line of hundreds of megabytes is fine.

### Is the result fully anonymous and GDPR safe?

No tool can promise that on its own. It pseudonymises the columns you configure; unconfigured columns, free text and JSON pass through unchanged. Read [Limitations](#limitations) and review your config with `--inspect` and `--check --strict`.

### Does it send my data anywhere?

No. The tool makes no network connections, and the output file is written with mode `0600` only after a complete, successful run.

## Development

```bash
npm test      # node --test, no dependencies
```

The fixtures in `test/fixtures/` are synthetic. Tests cover every escape sequence, chunk boundaries at every size from 1 byte up, a 5 MB extended INSERT, a 3 MB single value, all 256 byte values in a blob, gzip input/output, phpMyAdmin multi-line exports with CRLF, and the CLI exit codes.

`test/mysql.integration.test.js` runs against a real server and is skipped unless `ANON_IT_HOST` is set. It seeds a database with awkward values, dumps it with the real `mysqldump` (default options, and `--hex-blob --complete-insert` with small statements through gzip files), anonymises the dump, restores it into a second database and compares the two with SQL: row counts, no original personal data left, untouched columns and tables unchanged, NULLs kept and the same email mapped to the same fake address across tables.

```bash
ANON_IT_HOST=127.0.0.1 ANON_IT_USER=root ANON_IT_PASSWORD=... node --test test/mysql.integration.test.js
```

CI runs `npm test` on Node 20, 22 and 24, and the integration test against MySQL 8.0, MySQL 8.4 and MariaDB 11.4 service containers.

## License

[MIT](LICENSE) © 2026 Muhammad Asim Saleem · [asimsaleem.dev](https://www.asimsaleem.dev)
