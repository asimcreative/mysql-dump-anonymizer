// Anonymisation strategies. Each column spec becomes a transformer that
// takes a parsed literal (see sqlvalue.js) and returns the replacement SQL
// text, or null to keep the original bytes untouched.

import crypto from 'node:crypto';
import { renderValue, utf8ToBytes, bytesToUtf8 } from './sqlvalue.js';
import { NAMES, LOCALES, CNIC_REGIONS, PK_MOBILE_NETWORKS } from './fakedata.js';

export const STRATEGIES = {
  keep: [],
  null: [],
  fixed: ['value'],
  mask: ['keepStart', 'keepEnd', 'char', 'keepDomain'],
  hash: ['length', 'prefix', 'numeric'],
  name: ['locale'],
  first_name: ['locale'],
  last_name: ['locale'],
  email: ['domain', 'style', 'locale'],
  phone: ['format', 'separator', 'keepPrefix'],
  cnic: ['dashes', 'keepGender'],
};

export const PHONE_FORMATS = ['preserve', 'pk', 'pk-intl'];

/**
 * Holds the HMAC key. With a user secret the output is deterministic across
 * runs (same input -> same fake value, in any table). Without one a random
 * per-run key is used: consistent within the run, different next time.
 */
export class Keyring {
  constructor(secret) {
    this.persistent = typeof secret === 'string' && secret.length > 0;
    this.key = this.persistent ? Buffer.from(secret, 'utf8') : crypto.randomBytes(32);
  }

  /** 32 bytes derived from (tag, value, counter). */
  digest(tag, bytes, counter = 0) {
    return crypto
      .createHmac('sha256', this.key)
      .update(`${tag}\0${counter}\0`)
      .update(Buffer.from(bytes, 'latin1'))
      .digest();
  }

  /** n decimal digits derived from (tag, value). */
  digits(tag, bytes, n) {
    let out = '';
    for (let counter = 0; out.length < n; counter++) {
      for (const b of this.digest(tag, bytes, counter)) {
        // Rejection sampling keeps every digit equally likely.
        if (b < 250) out += String(b % 10);
        if (out.length === n) break;
      }
    }
    return out;
  }
}

function pick(list, digest, offset) {
  return list[digest.readUInt32BE(offset) % list.length];
}

function namesFrom(d, locale) {
  const names = NAMES[locale];
  return { first: pick(names.first, d, 0), last: pick(names.last, d, 4) };
}

function fakeName(keyring, bytes, locale) {
  return namesFrom(keyring.digest('name', bytes), locale);
}

// Results are cached per column: real dumps repeat values (the same email
// in many orders) and the HMAC is the expensive part.
const CACHE_MAX = 50000;

function maskText(text, { keepStart = 1, keepEnd = 1, char = '*' }) {
  const chars = Array.from(text);
  if (chars.length <= keepStart + keepEnd) return char.repeat(chars.length);
  return chars.slice(0, keepStart).join('') + char.repeat(chars.length - keepStart - keepEnd) + (keepEnd ? chars.slice(-keepEnd).join('') : '');
}

/**
 * "+92 300-1234567", "0092300...", "0300..." -> "3001234567" (national number).
 * People also write the country code and the leading 0 together
 * ("+92 0300 1234567", "+92 (0)300 1234567"); that is the same number.
 */
function pkNational(digits) {
  let d = digits;
  if (d.startsWith('0092')) d = d.slice(4);
  else if (d.startsWith('92') && (d.length === 12 || (d.length === 13 && d[2] === '0'))) d = d.slice(2);
  return d.startsWith('0') ? d.slice(1) : d;
}

/**
 * Validates a column spec and fills in defaults. Accepts a bare strategy
 * name ("email"), null (the null strategy) or an object with `strategy`.
 */
export function normalizeSpec(spec, where = 'column') {
  let s;
  if (spec === null) s = { strategy: 'null' };
  else if (typeof spec === 'string') s = { strategy: spec };
  else if (typeof spec === 'object' && !Array.isArray(spec)) s = { ...spec };
  else throw new Error(`${where}: expected a strategy name or an object`);

  if (typeof s.strategy !== 'string' || !Object.prototype.hasOwnProperty.call(STRATEGIES, s.strategy)) {
    throw new Error(`${where}: unknown strategy ${JSON.stringify(s.strategy)} (use ${Object.keys(STRATEGIES).join(', ')})`);
  }
  const allowed = new Set(['strategy', ...STRATEGIES[s.strategy]]);
  for (const k of Object.keys(s)) {
    if (!allowed.has(k)) throw new Error(`${where}: option "${k}" is not valid for strategy ${s.strategy}`);
  }

  const int = (k, def, min, max) => {
    if (s[k] === undefined) return def;
    if (!Number.isInteger(s[k]) || s[k] < min || s[k] > max) throw new Error(`${where}: ${k} must be an integer from ${min} to ${max}`);
    return s[k];
  };

  switch (s.strategy) {
    case 'fixed':
      if (!('value' in s)) throw new Error(`${where}: fixed needs a value`);
      if (s.value !== null && !['string', 'number', 'boolean'].includes(typeof s.value)) {
        throw new Error(`${where}: fixed value must be a string, number, boolean or null`);
      }
      break;
    case 'mask':
      s.keepStart = int('keepStart', 1, 0, 1000);
      s.keepEnd = int('keepEnd', 1, 0, 1000);
      s.char = s.char === undefined ? '*' : String(s.char);
      if (Array.from(s.char).length !== 1) throw new Error(`${where}: char must be a single character`);
      s.keepDomain = Boolean(s.keepDomain);
      break;
    case 'hash':
      s.numeric = Boolean(s.numeric);
      s.length = int('length', s.numeric ? 9 : 16, 1, s.numeric ? 18 : 64);
      s.prefix = s.prefix === undefined ? '' : String(s.prefix);
      break;
    case 'name':
    case 'first_name':
    case 'last_name':
    case 'email':
      s.locale = s.locale === undefined ? 'en' : s.locale;
      if (!LOCALES.includes(s.locale)) throw new Error(`${where}: locale must be one of ${LOCALES.join(', ')}`);
      if (s.strategy === 'email') {
        s.domain = s.domain === undefined ? 'example.com' : String(s.domain);
        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s.domain)) throw new Error(`${where}: domain is not a valid domain name`);
        s.style = s.style === undefined ? 'name' : s.style;
        if (!['name', 'hash'].includes(s.style)) throw new Error(`${where}: style must be name or hash`);
      }
      break;
    case 'phone':
      s.format = s.format === undefined ? 'preserve' : s.format;
      if (!PHONE_FORMATS.includes(s.format)) throw new Error(`${where}: format must be one of ${PHONE_FORMATS.join(', ')}`);
      s.separator = s.separator === undefined ? '-' : String(s.separator);
      s.keepPrefix = int('keepPrefix', 0, 0, 15);
      break;
    case 'cnic':
      if (s.dashes !== undefined && !['auto', true, false].includes(s.dashes)) throw new Error(`${where}: dashes must be auto, true or false`);
      s.dashes = s.dashes === undefined ? 'auto' : s.dashes;
      s.keepGender = Boolean(s.keepGender);
      break;
    default:
      break;
  }
  return s;
}

/** Whether the strategy needs the secret to be useful (deterministic by design). */
export function needsSecret(spec) {
  return spec.strategy === 'hash';
}

/**
 * Builds the transformer for a normalised spec.
 * Returns (value) => string | null. NULL values always stay NULL.
 */
export function makeTransformer(spec, keyring) {
  const s = spec;
  const asBytes = (text, numeric = false) => ({ type: 'bytes', bytes: utf8ToBytes(text), numeric });

  const fn = {
    keep: () => null,
    null: () => ({ type: 'null' }),
    fixed: () => {
      const v = s.value;
      if (v === null) return { type: 'null' };
      if (typeof v === 'number') return { type: 'raw', text: String(v) };
      if (typeof v === 'boolean') return { type: 'raw', text: v ? '1' : '0' };
      return asBytes(v);
    },
    mask: (bytes) => {
      const text = bytesToUtf8(bytes);
      const at = text.lastIndexOf('@');
      if (s.keepDomain && at > 0) return asBytes(maskText(text.slice(0, at), s) + text.slice(at));
      return asBytes(maskText(text, s));
    },
    hash: (bytes) => {
      if (s.numeric) {
        const d = keyring.digits('hash', bytes, s.length);
        return asBytes(s.prefix + (d[0] === '0' ? '1' + d.slice(1) : d), s.prefix === '');
      }
      return asBytes(s.prefix + keyring.digest('hash', bytes).toString('hex').slice(0, s.length));
    },
    name: (bytes) => {
      const n = fakeName(keyring, bytes, s.locale);
      return asBytes(`${n.first} ${n.last}`);
    },
    first_name: (bytes) => asBytes(fakeName(keyring, bytes, s.locale).first),
    last_name: (bytes) => asBytes(fakeName(keyring, bytes, s.locale).last),
    email: (bytes) => {
      // Normalise so "Ali@X.com " and "ali@x.com" map to the same address.
      const norm = utf8ToBytes(bytesToUtf8(bytes).trim().toLowerCase());
      // One HMAC: bytes 0-7 pick the name, bytes 8+ make the unique tag.
      const d = keyring.digest('email', norm);
      if (s.style === 'hash') return asBytes(`user.${d.subarray(8, 16).toString('hex')}@${s.domain}`);
      const n = namesFrom(d, s.locale);
      return asBytes(`${n.first}.${n.last}.${d.subarray(8, 13).toString('hex')}@${s.domain}`.toLowerCase());
    },
    phone: (bytes) => {
      const digits = bytes.replace(/\D/g, '');
      if (s.format === 'preserve') {
        const fresh = keyring.digits('phone', digits, digits.length);
        let i = 0;
        let out = '';
        for (const c of bytes) {
          if (c >= '0' && c <= '9') {
            out += i < s.keepPrefix ? c : fresh[i];
            i++;
          } else out += c;
        }
        return asBytes(out, /^\d+$/.test(out));
      }
      const national = pkNational(digits);
      const d = keyring.digits('phone-pk', national, 9);
      const net = PK_MOBILE_NETWORKS[Number(d[0]) % PK_MOBILE_NETWORKS.length];
      const rest = d.slice(1); // 8 digits
      if (s.format === 'pk-intl') return asBytes(`+923${net}${rest}`);
      return asBytes(`03${net}${rest[0]}${s.separator}${rest.slice(1)}`, s.separator === '');
    },
    cnic: (bytes) => {
      const digits = bytes.replace(/\D/g, '');
      const d = keyring.digits('cnic', digits, 13);
      let out = CNIC_REGIONS[Number(d[0]) % CNIC_REGIONS.length] + d.slice(1, 12);
      let last = Number(d[12]);
      if (s.keepGender && digits.length > 0) {
        const wantOdd = Number(digits[digits.length - 1]) % 2 === 1;
        if ((last % 2 === 1) !== wantOdd) last = (last + 1) % 10;
      }
      out += String(last);
      const dashes = s.dashes === 'auto' ? bytes.includes('-') : s.dashes;
      if (dashes) return asBytes(`${out.slice(0, 5)}-${out.slice(5, 12)}-${out.slice(12)}`);
      return asBytes(out, true);
    },
  }[s.strategy];

  const replacesAnything = s.strategy === 'null' || s.strategy === 'fixed';
  const cache = new Map();

  return function transform(value) {
    if (value.kind === 'null') return null;
    if (s.strategy === 'keep') return null;
    if (replacesAnything) return renderValue(value, fn());
    let bytes;
    if (value.kind === 'string' || value.kind === 'hex') bytes = value.bytes;
    else if (value.kind === 'number') bytes = value.raw.trim();
    else return null; // expressions and bit literals: nothing sensible to fake
    if (bytes.length === 0) return null; // empty stays empty, there is nothing to hide
    let out = cache.get(bytes);
    if (out === undefined) {
      out = fn(bytes);
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(bytes, out);
    }
    return renderValue(value, out);
  };
}
