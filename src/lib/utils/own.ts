// Building objects from untrusted keys: `out[key] = value` with key "__proto__" sets the prototype
// instead of adding a field, so copies of JSON data would silently lose it.

/** Sets `key` as an own, enumerable data property of `obj`, whatever the key (`__proto__` included). */
export function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  // Only "__proto__" is an accessor on Object.prototype; plain assignment is much faster for the rest.
  if (key === "__proto__") Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  else obj[key] = value;
}
