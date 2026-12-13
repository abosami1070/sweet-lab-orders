// Load every row of a list in pages, because the Data API caps one response (1000 rows by default).
// A failed page or a list beyond `limit` throws instead of returning a silently shortened list.
export const PAGE_ROWS = 500;

type PageResult<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

export async function selectAll<T>(
  page: (from: number, to: number) => PageResult<T>,
  { limit = 10_000 }: { limit?: number } = {}
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE_ROWS - 1);
    if (error || !data) throw new Error('ERR_DATA_LOAD');
    rows.push(...data);
    if (data.length < PAGE_ROWS) return rows;
    if (rows.length >= limit) throw new Error('ERR_DATA_LOAD');
  }
}
