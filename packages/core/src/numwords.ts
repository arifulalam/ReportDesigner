/**
 * NumberToWords(n, language?, major?, minor?) — a number spelled out.
 *
 * languages: "en" (million/billion), "en-in" (lakh/crore), "bn" (Bangla, lakh/crore: কোটি লাখ হাজার শত).
 * Without `major` the fraction is read digit by digit ("point four five"); with it the result is money:
 * `NumberToWords(1234.5, "en-in", "Taka", "Paisa")` is "one thousand two hundred thirty-four Taka and fifty Paisa".
 * Values with |n| >= 1e15 or that are not finite give "". Shared with the Rust engine (conformance vectors).
 */

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const WESTERN = ['', 'thousand', 'million', 'billion', 'trillion'];

const BN = [
  'শূন্য', 'এক', 'দুই', 'তিন', 'চার', 'পাঁচ', 'ছয়', 'সাত', 'আট', 'নয়', 'দশ', 'এগারো', 'বারো', 'তেরো', 'চৌদ্দ', 'পনেরো', 'ষোলো', 'সতেরো', 'আঠারো', 'উনিশ',
  'বিশ', 'একুশ', 'বাইশ', 'তেইশ', 'চব্বিশ', 'পঁচিশ', 'ছাব্বিশ', 'সাতাশ', 'আটাশ', 'ঊনত্রিশ',
  'ত্রিশ', 'একত্রিশ', 'বত্রিশ', 'তেত্রিশ', 'চৌত্রিশ', 'পঁয়ত্রিশ', 'ছত্রিশ', 'সাঁইত্রিশ', 'আটত্রিশ', 'ঊনচল্লিশ',
  'চল্লিশ', 'একচল্লিশ', 'বিয়াল্লিশ', 'তেতাল্লিশ', 'চুয়াল্লিশ', 'পঁয়তাল্লিশ', 'ছেচল্লিশ', 'সাতচল্লিশ', 'আটচল্লিশ', 'ঊনপঞ্চাশ',
  'পঞ্চাশ', 'একান্ন', 'বায়ান্ন', 'তিপ্পান্ন', 'চুয়ান্ন', 'পঞ্চান্ন', 'ছাপ্পান্ন', 'সাতান্ন', 'আটান্ন', 'ঊনষাট',
  'ষাট', 'একষট্টি', 'বাষট্টি', 'তেষট্টি', 'চৌষট্টি', 'পঁয়ষট্টি', 'ছেষট্টি', 'সাতষট্টি', 'আটষট্টি', 'ঊনসত্তর',
  'সত্তর', 'একাত্তর', 'বাহাত্তর', 'তিয়াত্তর', 'চুয়াত্তর', 'পঁচাত্তর', 'ছিয়াত্তর', 'সাতাত্তর', 'আটাত্তর', 'ঊনআশি',
  'আশি', 'একাশি', 'বিরাশি', 'তিরাশি', 'চুরাশি', 'পঁচাশি', 'ছিয়াশি', 'সাতাশি', 'আটাশি', 'ঊননব্বই',
  'নব্বই', 'একানব্বই', 'বিরানব্বই', 'তিরানব্বই', 'চুরানব্বই', 'পঁচানব্বই', 'ছিয়ানব্বই', 'সাতানব্বই', 'আটানব্বই', 'নিরানব্বই',
];

type Lang = 'en' | 'en-in' | 'bn';

function below100(n: number, lang: Lang): string {
  if (lang === 'bn') return BN[n];
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
}

function below1000(n: number, lang: Lang): string {
  const h = Math.floor(n / 100), r = n % 100;
  const parts: string[] = [];
  if (h) parts.push(below100(h, lang), lang === 'bn' ? 'শত' : 'hundred');
  if (r) parts.push(below100(r, lang));
  return parts.join(' ');
}

/** n >= 0, integer, < 1e15 */
function words(n: number, lang: Lang): string {
  if (n === 0) return lang === 'bn' ? BN[0] : ONES[0];
  const parts: string[] = [];
  if (lang === 'en') {
    const groups: number[] = [];
    for (let m = n; m > 0; m = Math.floor(m / 1000)) groups.push(m % 1000);
    for (let i = groups.length - 1; i >= 0; i--) {
      if (!groups[i]) continue;
      parts.push(below1000(groups[i], lang));
      if (WESTERN[i]) parts.push(WESTERN[i]);
    }
    return parts.join(' ');
  }
  const bn = lang === 'bn';
  const crore = Math.floor(n / 1e7); let rem = n % 1e7;
  const lakh = Math.floor(rem / 1e5); rem %= 1e5;
  const thousand = Math.floor(rem / 1000); rem %= 1000;
  if (crore) parts.push(words(crore, lang), bn ? 'কোটি' : 'crore');
  if (lakh) parts.push(below100(lakh, lang), bn ? 'লাখ' : 'lakh');
  if (thousand) parts.push(below100(thousand, lang), bn ? 'হাজার' : 'thousand');
  if (rem) parts.push(below1000(rem, lang));
  return parts.join(' ');
}

export function numberToWords(x: number, language?: string, major?: string, minor?: string): string {
  const l = (language ?? 'en').toLowerCase();
  const lang: Lang = l === 'bn' || l.startsWith('bn-') ? 'bn' : l === 'en-in' ? 'en-in' : 'en';
  if (!Number.isFinite(x) || Math.abs(x) >= 1e15) return '';
  const abs = Math.abs(x);
  let int = Math.floor(abs);
  const money = major !== undefined;
  const scale = money ? 100 : 1e6;
  let frac = Math.floor((abs - int) * scale + 0.5);
  if (frac >= scale) { int += 1; frac = 0; }
  let out = words(int, lang);
  if (money) {
    out += ' ' + major;
    if (frac > 0) out += ' ' + (lang === 'bn' ? 'এবং' : 'and') + ' ' + words(frac, lang) + (minor ? ' ' + minor : '');
  } else if (frac > 0) {
    const digits = String(frac).padStart(6, '0').replace(/0+$/, '');
    out += ' ' + (lang === 'bn' ? 'দশমিক' : 'point') + ' ' + [...digits].map(d => (lang === 'bn' ? BN[+d] : ONES[+d])).join(' ');
  }
  if (x < 0 && (int > 0 || frac > 0)) out = (lang === 'bn' ? 'ঋণাত্মক ' : 'minus ') + out;
  return out;
}
