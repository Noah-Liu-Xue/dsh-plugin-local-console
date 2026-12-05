/**
 * Read a dotted path from nested plain data; `undefined` when absent.
 *
 * Kept dependency-free and total: adapters that read a foreign service payload
 * must never throw on a missing branch, because the service may evolve.
 *
 * @param {unknown} value
 * @param {string} dotted e.g. `snapshot.generated_at` or `items.0.name`
 * @returns {unknown}
 */
export function at(value, dotted) {
  let current = value
  for (const key of String(dotted).split('.')) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      const index = Number(key)
      if (!Number.isInteger(index)) return undefined
      current = current[index]
    } else if (typeof current === 'object') {
      current = current[key]
    } else {
      return undefined
    }
  }
  return current
}
