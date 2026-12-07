/** Date helpers. All dates are plain YYYY-MM-DD strings in UTC to avoid timezone drift. */

export function addDays(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekday(date: string): number {
  return new Date(date + 'T00:00:00Z').getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000);
}

export function isValidDate(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'))
    && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekdayName = (date: string) => WEEKDAYS[weekday(date)];

/**
 * Season tags so a "cheap" price that is cheap for a bad reason is never sold as a bargain.
 * Caribbean hurricane season: June 1 - November 30.
 */
export function seasonTags(date: string): string[] {
  const [, m, d] = date.split('-').map(Number);
  const tags: string[] = [];
  if (m >= 6 && m <= 11) tags.push('hurricane_season');
  if ((m === 12 && d >= 18) || (m === 1 && d <= 4)) tags.push('holidays');
  if (m === 3 || (m === 4 && d <= 15)) tags.push('spring_break');
  if ((m === 11 && d >= 20 && d <= 30)) tags.push('thanksgiving');
  if ((m === 4 && d > 15) || m === 5) tags.push('shoulder');
  return tags;
}
