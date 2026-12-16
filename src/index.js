// Programmatic API.
export { DumpProcessor, DumpError, anonymizeBuffer } from './dump.js';
export { anonymizeFile, AnonymizeTransform } from './io.js';
export { loadConfig, validateConfig, ConfigError } from './config.js';
export { Keyring, normalizeSpec, makeTransformer, STRATEGIES } from './strategies.js';
export { parseYaml } from './yaml.js';
