// File and stream plumbing: gzip detection on input, optional gzip output,
// and an atomic write (temporary file renamed on success).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DumpProcessor } from './dump.js';

/** Yields input Buffers, gunzipping when the data starts with the gzip magic bytes. */
export async function* openChunks(src) {
  const raw = src === '-' ? process.stdin : fs.createReadStream(src, { highWaterMark: 1024 * 1024 });
  const it = raw[Symbol.asyncIterator]();
  const first = await it.next();
  if (first.done) return;
  const rest = (async function* () {
    yield first.value;
    for (;;) {
      const n = await it.next();
      if (n.done) return;
      yield n.value;
    }
  })();
  const head = first.value;
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
    const gunzip = zlib.createGunzip();
    const feeding = pipeline(Readable.from(rest), gunzip).catch((err) => gunzip.destroy(err));
    yield* gunzip;
    await feeding;
    return;
  }
  yield* rest;
}

export class AnonymizeTransform extends Transform {
  constructor(config, keyring) {
    super();
    this.processor = new DumpProcessor(config, keyring);
  }

  _transform(chunk, _enc, cb) {
    try {
      const out = this.processor.push(chunk.toString('latin1'));
      if (out) this.push(Buffer.from(out, 'latin1'));
      cb();
    } catch (err) {
      cb(err);
    }
  }

  _flush(cb) {
    try {
      const out = this.processor.end();
      if (out) this.push(Buffer.from(out, 'latin1'));
      cb();
    } catch (err) {
      cb(err);
    }
  }
}

class NullSink extends Transform {
  _transform(_chunk, _enc, cb) {
    cb();
  }
}

/**
 * Runs the anonymiser from `input` to `output`.
 * options: { input, output ('-' = stdout, null = discard), gzip, force, config, keyring }
 * Resolves with the processor summary.
 */
export async function anonymizeFile(options) {
  const { input, output, config, keyring } = options;
  const toFile = output && output !== '-';
  const gzip = Boolean(options.gzip || (toFile && output.toLowerCase().endsWith('.gz')));

  if (toFile && input !== '-' && path.resolve(input) === path.resolve(output)) {
    throw Object.assign(new Error('output must be a different file than input'), { usage: true });
  }
  if (toFile && !options.force && fs.existsSync(output)) {
    throw Object.assign(new Error(`${output} already exists (use --force to overwrite)`), { usage: true });
  }
  if (input !== '-' && !fs.existsSync(input)) {
    throw new Error(`cannot open ${input}: no such file`);
  }

  const transform = new AnonymizeTransform(config, keyring);
  const stages = [Readable.from(openChunks(input)), transform];
  if (gzip && output !== null) stages.push(zlib.createGzip({ level: 6 }));

  let tmp = null;
  if (output === null) stages.push(new NullSink());
  else if (toFile) {
    tmp = path.join(path.dirname(path.resolve(output)), `.${path.basename(output)}.${process.pid}.tmp`);
    stages.push(fs.createWriteStream(tmp, { mode: 0o600 }));
  } else {
    stages.push(process.stdout);
  }

  try {
    await pipeline(...stages);
  } catch (err) {
    if (tmp) fs.rmSync(tmp, { force: true });
    throw err;
  }
  if (tmp) fs.renameSync(tmp, output);
  return transform.processor.summary();
}
