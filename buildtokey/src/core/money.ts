import type { Money } from './types.ts';

export function dollars(n: number): Money {
  const c = Math.round(n * 100);
  assertCents(c);
  return c;
}

export function assertCents(c: Money): void {
  if (!Number.isSafeInteger(c)) throw new Error(`Money must be integer cents, got ${c}`);
}

export function fmt(c: Money | null): string {
  if (c === null) return 'price pending — from spec sheet';
  const sign = c < 0 ? '-' : '';
  const abs = Math.abs(c);
  return `${sign}$${Math.floor(abs / 100).toLocaleString('en-US')}${abs % 100 ? '.' + String(abs % 100).padStart(2, '0') : ''}`;
}

export function fmtDelta(c: Money): string {
  return (c >= 0 ? '+' : '') + fmt(c);
}
