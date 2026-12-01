/**
 * Culture: locale-aware numbers and dates, currency symbols and time zones.
 * All tables live in culture.data.json, shared with the Rust engine (so both print the same text and no
 * platform ICU/time-zone database is involved). A report opts in with `culture: { locale, currency, timeZone }`;
 * without it every format function keeps its plain, locale-free output.
 */
import data from './culture.data.json' with { type: 'json' };

export interface CultureSpec { locale?: string; currency?: string; timeZone?: string }

export interface LocaleData {
  group: string; decimal: string; indian: boolean; digits: string; currencySuffix: boolean;
  months: string[]; monthsShort: string[]; days: string[]; daysShort: string[]; am: string; pm: string;
}

const LOCALES = data.locales as unknown as Record<string, LocaleData>;
const CURRENCIES = data.currencies as Record<string, string>;
const ZONES = new Map(Object.entries(data.zones as Record<string, { offset: number; rule: string }>).map(([k, v]) => [k.toLowerCase(), v]));

/** "bn-BD" -> bn, "en-IN" -> en-in, "en-US" -> en; unknown -> en */
export function localeData(locale?: string): LocaleData {
  const l = (locale ?? 'en').toLowerCase().replace('_', '-');
  return LOCALES[l] ?? LOCALES[l.split('-')[0]] ?? LOCALES.en;
}

/** "BDT" -> the currency sign; anything else is returned unchanged */
export function currencySymbol(code: string): string {
  return CURRENCIES[code] ?? code;
}

/** Insert the locale's group separator: thousands, or lakh/crore (3 then 2 digits) for Indian locales. `int` must be ASCII digits. */
export function groupDigits(int: string, ld: LocaleData): string {
  if (!/^\d+$/.test(int)) return int;
  if (ld.indian) {
    if (int.length <= 3) return int;
    let head = int.slice(0, -3);
    const parts: string[] = [];
    while (head.length > 2) { parts.unshift(head.slice(-2)); head = head.slice(0, -2); }
    if (head) parts.unshift(head);
    return parts.join(ld.group) + ld.group + int.slice(-3);
  }
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ld.group);
}

/** ASCII digits -> the locale's own digits (Bangla, Devanagari); other locales are unchanged */
export function nativeDigits(s: string, ld: LocaleData): string {
  if (!ld.digits) return s;
  const d = Array.from(ld.digits);
  return s.replace(/[0-9]/g, c => d[+c]);
}

// ---- time zones -------------------------------------------------------------------------------------------

const dayOfMonth = (year: number, month0: number, nth: number): number => {
  const first = new Date(Date.UTC(year, month0, 1)).getUTCDay();   // 0 = Sunday
  const firstSunday = 1 + ((7 - first) % 7);
  if (nth > 0) return firstSunday + 7 * (nth - 1);
  const dim = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
  return firstSunday + 7 * Math.floor((dim - firstSunday) / 7);    // last Sunday
};
const at = (year: number, month0: number, nth: number, minutes: number) => Date.UTC(year, month0, dayOfMonth(year, month0, nth)) + minutes * 60000;

function isDst(rule: string, std: number, utcMs: number): boolean {
  const y = new Date(utcMs + std * 60000).getUTCFullYear();
  switch (rule) {
    case 'us': return utcMs >= at(y, 2, 2, 120 - std) && utcMs < at(y, 10, 1, 120 - (std + 60));
    case 'eu': return utcMs >= at(y, 2, -1, 60) && utcMs < at(y, 9, -1, 60);
    case 'au': return utcMs >= at(y, 9, 1, 120 - std) || utcMs < at(y, 3, 1, 120 - std);
    case 'nz': return utcMs >= at(y, 8, -1, 120 - std) || utcMs < at(y, 3, 1, 120 - std);
    default: return false;
  }
}

/** UTC offset in minutes of an IANA name from the built-in table ("Asia/Dhaka") or a fixed offset ("+06:00", "UTC+5:30"); undefined if unknown */
export function zoneOffset(zone: string, utcMs: number): number | undefined {
  const z = zone.trim();
  if (/^(utc|gmt|z)$/i.test(z)) return 0;
  const m = /^(?:utc|gmt)?([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(z);
  if (m) {
    const h = +m[2], mi = m[3] ? +m[3] : 0;
    if (h > 23 || mi > 59) return undefined;
    return (m[1] === '-' ? -1 : 1) * (h * 60 + mi);
  }
  const e = ZONES.get(z.toLowerCase());
  if (!e) return undefined;
  return e.offset + (e.rule && isDst(e.rule, e.offset, utcMs) ? 60 : 0);
}
