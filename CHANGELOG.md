# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.4] - 2026-12-31

Published from GitHub Actions with npm provenance, so npm shows where and how this version was built.

## [1.0.3] - 2026-12-31

Published to npm as `@asimcreative/mysql-dump-anonymizer`.

### Fixed

- A missing or unreadable secret no longer ends with "Try --help.", since the help text cannot fix it. Wrong options still point to `--help`.
- The summary showed a dump just under the next unit, such as 1,048,575 bytes, as `1024.0 KB`. It now shows `1.0 MB`.
- A string literal in an `ON DUPLICATE KEY UPDATE` tail (`... UPDATE name='Real Name'`) is copied unchanged, as before, but it now gives a warning and exit code 3, like the other cases where data may not be anonymised. `VALUES(col)` references do not warn.

## [1.0.2] - 2026-12-21

### Fixed

- YAML config: an apostrophe inside an unquoted value (`it's`, `O'Brien`) no longer stops a trailing `# comment` from being stripped, so the comment is not read as part of the value.
- `phone` with a `pk` format: a number written with both the country code and the leading 0 (`+92 0300 1234567`, `0092 0300 1234567`) now gets the same fake as `0300-1234567`, instead of a different one.
- A configured column whose value is a function call or a bit literal (`b'101'`) was left unchanged without a word. It now gives a warning and exit code 3, like the other cases where data may not be anonymised. `null` and `fixed` do replace such values.

## [1.0.1] - 2026-12-16

### Changed

- README: new Limitations section. The tool pseudonymises the columns you configure (it is not anonymisation in the GDPR sense), unconfigured columns pass through unchanged, and personal data inside free text or JSON is not found.
- Node.js 20 or newer is required (`engines`); Node 18 is end of life.
- README: the static "tests" badge is replaced by a plain note on how to run the tests.

## [1.0.0] - 2026-12-16

### Added

- Streaming rewriter for mysqldump, phpMyAdmin and Adminer SQL dumps, plain or gzip (detected from the data), from a file or stdin.
- Byte-exact copy of everything that is not a configured value: schema, comments, untouched tables and columns, invalid UTF-8 and binary data.
- Parser for extended and multi-line INSERT/REPLACE statements with column lists, quoted strings with all mysqldump escapes, doubled quotes, `_charset` introducers, hex literals, NULL and numbers.
- Column mapping from INSERT column lists, preceding CREATE TABLE statements (skipping computed columns) or a `columnOrder` setting.
- Strategies: `keep`, `null`, `fixed`, `mask`, `hash` (HMAC-SHA256), `name`, `first_name`, `last_name`, `email`, `phone` (preserve, `pk`, `pk-intl`) and `cnic`, with `en` and `pk` name lists.
- Deterministic fakes keyed by a secret for referential consistency.
- YAML (subset) or JSON config with table wildcards and `db.table` names.
- `--inspect` and `--init` to list tables and suggest a starter config.
- CLI with gzip output, atomic `0600` writes, `--check`, `--strict`, `--json-summary`, `--secret-env`, `--secret-file`, and exit code `3` when configured data may not have been anonymised.
- Example configs for a generic shop, Laravel and WordPress.
