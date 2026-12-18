// Keep in sync with SHADOWED_MODULES in artifacts/api-server/src/lib/safety.ts.
// A student file named e.g. `random.py` is imported instead of Python's own
// `random` module, which gives very confusing errors.
const SHADOWED_MODULES = new Set([
  'pylearn', 'turtle', 'random', 'math', 'time', 'datetime', 'string', 'json',
  're', 'os', 'sys', 'statistics', 'itertools', 'collections', 'functools',
  'copy', 'csv', 'calendar', 'fractions', 'decimal', 'typing', 'enum',
  'dataclasses', 'pathlib', 'secrets', 'textwrap', 'operator', 'heapq',
  'bisect', 'array', 'queue', 'threading', 'abc', 'io', 'types', 'base64',
  'hashlib', 'inspect', 'keyword', 'numbers', 'pprint', 'struct', 'unittest',
  'uuid', 'warnings', 'weakref', 'zlib', 'code', 'token', 'this', 'antigravity',
]);

/** Returns the module a filename would hide (e.g. "random"), or null. */
export function shadowedModuleName(filename: string): string | null {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\.py$/.exec(filename.trim());
  if (!m) return null;
  const mod = m[1].toLowerCase();
  return SHADOWED_MODULES.has(mod) ? mod : null;
}
