/**
 * Converts Date instances inside server read-models into ISO strings for Client Components
 * without the CPU and heap overhead of JSON.parse(JSON.stringify(...)).
 */
export type SerializedForClient<T> = T extends Date
  ? string
  : T extends ReadonlyArray<infer U>
    ? Array<SerializedForClient<U>>
    : T extends object
      ? { [K in keyof T]: SerializedForClient<T[K]> }
      : T;

export function serializeForClient<T>(value: T): SerializedForClient<T> {
  if (value === null || value === undefined || typeof value !== "object") {
    return value as SerializedForClient<T>;
  }
  if (value instanceof Date) {
    return value.toISOString() as SerializedForClient<T>;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      const converted = serializeForClient(item);
      if (converted !== item) changed = true;
      next[i] = converted;
    }
    return (changed ? next : value) as SerializedForClient<T>;
  }
  let changed = false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const next: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const prop = record[key];
    if (prop === undefined) continue;
    const converted = serializeForClient(prop);
    if (converted !== prop) changed = true;
    next[key] = converted;
  }
  return (changed ? next : value) as SerializedForClient<T>;
}
