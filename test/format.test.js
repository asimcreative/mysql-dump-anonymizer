import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes } from '../src/cli.js';

test('formatBytes picks the unit after rounding', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(1024 * 1024 - 1), '1.0 MB', 'just under 1 MB is not shown as 1024.0 KB');
  assert.equal(formatBytes(1024 * 1024 - 103), '1023.9 KB');
  assert.equal(formatBytes(5 * 1024 ** 3), '5.0 GB');
});
