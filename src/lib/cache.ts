/** Coalesce identical requests in a warm server process. After the deadline
 * even the first visitor gets a fresh read. Failures are immediately retryable. */
export function cacheFor<A extends (string | number)[], R>(
  load: (...args: A) => Promise<R>,
  seconds: number,
  capacity = 64,
): (...args: A) => Promise<R> {
  const entries = new Map<string, { expires: number; value: Promise<R> }>();
  return (...args) => {
    const key = JSON.stringify(args);
    const cached = entries.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    entries.delete(key);
    if (entries.size >= capacity) entries.delete(entries.keys().next().value!);

    const value = load(...args).catch((error) => {
      if (entries.get(key)?.value === value) entries.delete(key);
      throw error;
    });
    entries.set(key, { value, expires: Date.now() + seconds * 1000 });
    return value;
  };
}
