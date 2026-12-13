// Query-string values are untrusted, including links pasted manually into the address bar.
export function pageNumber(value: string | string[] | undefined): number {
  if (typeof value !== 'string' || !/^[1-9]\d{0,5}$/.test(value)) return 1;
  return Number(value);
}

export function calendarDate(value: string | undefined): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : '';
}

export function listingHref(path: string, values: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const search = query.toString();
  return `${path}${search ? `?${search}` : ''}`;
}

// Free-text shop search placed inside a PostgREST or() filter: keep letters, digits and spaces only,
// so commas, parentheses or wildcards cannot change the filter.
export function shopSearch(value: string | string[] | undefined): string {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}
