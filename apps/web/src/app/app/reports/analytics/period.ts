const day = 86400000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
export function reportPeriod(
  p: Record<string, string | undefined>,
  now = new Date(),
) {
  const end = ymd(now),
    year = now.getUTCFullYear(),
    month = now.getUTCMonth();
  const startMonth =
    p.preset === 'month'
      ? month
      : p.preset === 'quarter'
        ? Math.floor(month / 3) * 3
        : 0;
  if (p.preset === 'custom' || (!p.preset && (p.from || p.to)))
    return { from: p.from ?? end, to: p.to ?? end };
  return { from: ymd(new Date(Date.UTC(year, startMonth, 1))), to: end };
}
export function preceding(from: string, to: string, comparison: string) {
  if (comparison === 'year') {
    const lastYear = (s: string) => {
      const date = new Date(s + 'T00:00:00Z');
      const y = date.getUTCFullYear(),
        m = date.getUTCMonth() + 1,
        d = date.getUTCDate();
      return ymd(
        new Date(
          Date.UTC(
            y - 1,
            m - 1,
            Math.min(d, new Date(Date.UTC(y - 1, m, 0)).getUTCDate()),
          ),
        ),
      );
    };
    return { from: lastYear(from), to: lastYear(to) };
  }
  const a = Date.parse(from),
    b = Date.parse(to);
  return { from: ymd(new Date(a - (b - a + day))), to: ymd(new Date(a - day)) };
}
