/** Run each task once, with at most `limit` operations in flight. */
export async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError('Use a positive integer for concurrency.')
  const queue = items.entries()
  // Keep the first rejection, stop taking new work and wait for every
  // handle already in use to be released before returning to the caller.
  let failure: { cause: unknown } | undefined
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    try {
      for (const [index, item] of queue) {
        if (failure) break
        await worker(item, index)
      }
    } catch (cause) {
      failure ??= { cause }
    }
  })
  await Promise.all(runners)
  if (failure) throw failure.cause
}

/** Keep output order independent of the order in which the tasks finish. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const values = new Array<R>(items.length)
  await forEachLimited(items, limit, async (item, index) => {
    values[index] = await worker(item)
  })
  return values
}
