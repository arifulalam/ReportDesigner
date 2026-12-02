/**
 * Generates conformance/expressions.json from the TypeScript reference evaluator.
 * Every implementation of the expression language (Rust core, SDKs) must reproduce
 * these results exactly. Regenerate only when the language contract changes:
 *   npm run conformance
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { evaluate, interpolate } from '../packages/core/src/expression.ts';

const here = dirname(fileURLToPath(import.meta.url));

const ROWS = [
  { Name: 'Acme', Amount: 100, Qty: 2, Region: 'N', Cust: { Name: 'A', City: 'X' }, D: '2026-01-31', Note: ' hi ', Flag: true, Tags: [1, 2] },
  { Name: 'Globex', Amount: 250.5, Qty: 3, Region: 'S', Cust: { Name: 'B', City: 'Y' }, D: '2026-02-28T10:30:00', Note: null, Flag: false },
  { Name: 'Initech', Amount: null, Qty: '4', Region: 'N', Cust: { Name: 'C' }, D: '2026-03-01T23:59:59.999Z', Note: '', Flag: true },
  { Name: 'Umbrella', Amount: '75', Qty: 1, Region: 'E', D: 'bad date', Note: 'x', Flag: false },
  { Name: 'Hooli', Amount: 524, Qty: 5, Region: 'N', D: '2026-05-05T10:00:00+06:00', Note: 'Hello', Flag: true },
  { Name: 'Stark', Amount: 'abc', Qty: 2, Region: 'S', D: null },
  { Name: 'বাংলা', Amount: 4908, Qty: 7, Region: 'W', D: '2026-12-25 08:15' },
];

const NOW = '2026-11-19T12:30:45.123Z';

function baseCtx() {
  return {
    row: ROWS[0],
    rows: ROWS,
    scopes: { report: ROWS, N: ROWS.filter(r => r.Region === 'N') },
    parameters: { Min: 5, Region: 'N', Name: 'x', Flag: true, Nested: { A: 1 } },
    variables: { __pageNum: 3, __totalPages: 9, __reportName: 'Inv', v1: 42 },
    groupValues: { Region: 'N', Year: 2026 },
    now: NOW,
  };
}

type Ctx = ReturnType<typeof baseCtx> & Record<string, unknown>;
const ctxs: Record<string, () => Partial<Ctx>> = {
  base: baseCtx,
  empty: () => ({ now: NOW }),
  norows: () => ({ ...baseCtx(), rows: undefined, scopes: undefined }),
  nullrow: () => ({ ...baseCtx(), row: undefined }),
  // report-level culture (report.culture)
  dhaka: () => ({ now: NOW, variables: { __culture: { locale: 'bn', currency: 'BDT', timeZone: 'Asia/Dhaka' } } }),
  india: () => ({ now: NOW, variables: { __culture: { locale: 'en-IN', currency: 'INR', timeZone: '+05:30' } } }),
  newyork: () => ({ now: '2026-07-04T03:30:00Z', variables: { __culture: { locale: 'en-US', currency: 'USD', timeZone: 'America/New_York' } } }),
  german: () => ({ now: NOW, variables: { __culture: { locale: 'de-DE', currency: 'EUR', timeZone: 'Europe/Berlin' } } }),
  badzone: () => ({ now: NOW, variables: { __culture: { locale: 'xx', timeZone: 'Mars/Olympus' } } }),
};

function toEvalCtx(c: Partial<Ctx>) {
  const { now, ...rest } = c as any;
  const variables = { ...(rest.variables ?? {}) };
  if (now) variables.__now = new Date(now);
  return { ...rest, variables };
}

function encode(x: unknown): Record<string, unknown> {
  if (x === undefined) return { t: 'undefined' };
  if (x === null) return { t: 'null' };
  if (typeof x === 'boolean') return { t: 'bool', v: x };
  if (typeof x === 'number') return { t: 'number', v: Object.is(x, -0) ? '-0' : String(x) };
  if (typeof x === 'string') return { t: 'string', v: x };
  if (x instanceof Date) return { t: 'date', v: isNaN(x.getTime()) ? 'Invalid Date' : x.toISOString() };
  if (Array.isArray(x)) return { t: 'array', v: String(x.length) };
  return { t: 'object', v: Object.keys(x as object).join(',') };
}

const groups: Record<string, (string | [string, string])[]> = {
  arithmetic: [
    '1 + 2 * 3', '(1 + 2) * 3', '10 - 4 - 3', '2 * 3 % 4', '10 % 3', '-7 % 3', '7 % -3', '5 / 2', '1 / 0', '-1 / 0', '0 / 0',
    '-2 * -3', '- - 4', '1 + + 2', '2 * (3 + 4) - 5 / 2', '0.1 + 0.2', '1e3', '1.2.3', '.5 + .5', '5. + 1', '100 / 3', '4.35 * 100',
    '123456789012345680000 * 10', '2 / 3', '1 - 0.9', '9007199254740993 + 0', '0.000001 * 0.1', '1000000 * 1000000 * 1000000 * 1000000',
    '"5" * "4"', '"5" - 2', '"a" * 2', 'null + 1', 'true + true', 'true * 5', '"" * 3',
  ],
  strings: [
    '"a" + "b"', '"a" + 1', '1 + "a"', '"n=" + null', 'null + "x"', '"x" + (0.1 + 0.2)', '"x" + 1000000000000000000000', '"x" + 0.0000001', '"x" + 123456789012345680000', '"x" + 0.000001', '"x" + (0 * -1)', '"x" + 1 / 3', '"x" + 100', '"x" + 1.5e3', '"x" + -0', '"x" + (5 / 2)',
    "'single' + \"double\"", '"it\\\'s"', "'a\\\\b'", '"tab\\tx"', '"unterminated', '"a\\',
    'Upper("abc")', 'Lower("ABC")', 'Upper("straße")', 'Lower("İ")', 'Trim("  x  ")', 'Trim(Note)', 'Len("hello")', 'Len(null)', 'Len("বাংলা")', 'Len("😀")', 'Len("a😀b")',
    'Left("hello", 2)', 'Left("hello", 0)', 'Left("hello", -1)', 'Left("hello", 99)', 'Left("hello")', 'Left(null, 2)',
    'Right("hello", 2)', 'Right("hello", 0)', 'Right("hello", -1)', 'Right("hello", 99)', 'Right("hello")',
    'Mid("hello", 2, 3)', 'Mid("hello", 2)', 'Mid("hello", 0, 2)', 'Mid("hello", 10, 2)', 'Mid("hello", 2, -1)', 'Mid("hello", 3, 99)', 'Substring("hello", 1, 1)',
    'Concat("a", 1, null, "b", true)', 'Concat()', 'Replace("a-b-c", "-", "+")', 'Replace("abc", "", "-")', 'Replace("aaa", "aa", "b")', 'Replace("x", "x")', 'Replace(null, "a", "b")',
    'Contains("hello", "ell")', 'Contains("hello", "")', 'Contains("hello", "z")', 'StartsWith("hello", "he")', 'EndsWith("hello", "lo")', 'EndsWith("hello", "")',
    'ToString(12.50)', 'ToString(null)', 'ToString(true)', 'ToString(Today())', 'Text(Now())', 'ToString(Parameters)', 'ToNumber("12.5")', 'ToNumber("  7 ")', 'ToNumber("")', 'ToNumber("0x10")',
    'ToNumber("1e3")', 'ToNumber("abc")', 'ToNumber(null)', 'ToNumber(true)', 'ToNumber("Infinity")', 'ToNumber("-Infinity")', 'ToNumber(".5")', 'ToNumber("5.")', 'ToNumber("1_000")', 'ToNumber("+5")', 'ToNumber("0b101")', 'ToNumber("0o17")', 'ToNumber("1e")',
  ],
  comparison: [
    '1 < 2', '2 <= 2', '3 > 2', '2 >= 3', '"10" > "9"', '"10" > 9', '10 > "9"', '"a" < "b"', '"B" < "a"', '"abc" < "abd"', '"" < "a"',
    'null < 1', 'null >= 0', 'null > -1', 'null == null', 'null == 0', 'null == ""', '1 == 1.0', '"1" == 1', '1 == "1.0"', '1 != 2', '"a" != "a"', 'true == 1', 'true == "true"', '"true" == true',
    '(0/0) == (0/0)', '(0/0) != (0/0)', '(0/0) < 1', '1 = 1', '2 = 3', 'Today() > "2026-01-01"', 'Today() == Today()', 'Today() > Today()', 'Now() >= Today()', 'Parameters == Parameters',
    '"é" < "f"', '"😀" > "z"', '"৳" > "z"', 'NoSuchField == null', 'NoSuchField > 1', 'NoSuchField < 1',
  ],
  logic: [
    '1 and 0', '1 and 2', '0 or 5', '0 or 0', '1 || 0', '1 && 0', 'not 0', 'not 1', 'not "a"', '!0', '! 1', '!!5', '!null', 'not (1 and 0)',
    '1 or 0 and 0', '(1 or 0) and 0', '0 and 1 or 1', 'null or "x"', '"" or 0', '0 and (1/0)', '1 or Unknown()', '0 and Unknown()',
    '(0/0) and 1', 'IIf(0/0, "nan-truthy", "nan-falsy")', 'IIf("0", "str0-truthy", "falsy")', 'IIf(" ", 1, 2)', 'IIf(null, 1, 2)', 'IIf(NoSuchField, 1, 2)',
    'IIf(1, "a", "b")', 'IIf(0, "a", "b")', 'IIf(1, "a")', 'IIf(0, "a")', 'If(1, 2, 3)', 'IIf(1, 2, Unknown())', 'IIf(0, Unknown(), 3)',
    '1 ? 2 : 3', '0 ? 2 : 3', '1 ? 0 ? 1 : 2 : 3', '0 ? 1 : 0 ? 2 : 3', 'Qty > 1 ? "many" : "one"',
    'Coalesce(null, null, 3)', 'Coalesce(null)', 'Coalesce()', 'IsNull(Note, "dflt")', 'Nvl(Amount, 0)', 'Coalesce(0, 1)', 'Coalesce("", 1)', 'Coalesce(NoSuchField, Unknown())',
    'In(2, 1, 2, 3)', 'In("2", 1, 2, 3)', 'In(null, null)', 'In(1)', 'In()', 'In(Region, "N", "S")',
  ],
  fields: [
    '{Name}', '{Amount}', '{ Name }', '{name}', '{NAME}', '{Cust.Name}', '{cust.name}', '{Cust.City}', '{Cust.Missing}', '{Missing.Deep.Path}', '{Tags}', '{Tags.length}', '{Tags.0}', '{Note}', '{Flag}', '{Name.length}',
    'Name', 'name', 'Amount + 1', 'Cust.Name', 'cust.Name', 'Cust.City + "!"', 'qty * 2', 'Qty', 'QTY', 'Missing', 'Cust', 'Cust.City.x',
    '{?Min}', '{? Min}', '{?Missing}', '{?Region}', 'Parameters.Min', 'Parameters.Nested.A', 'Parameters.Missing', 'Parameters', 'Parameters.Flag', '{?Min} * 2',
    'Variables.v1', 'Variables.Missing', 'PageNum()', 'TotalPages()', 'ReportName()', 'Variables', 'Variables.__pageNum',
    'Groups.Region', 'Groups.Year + 1', 'Groups', 'Groups.Missing', 'Cust.Name.length', '(Cust).Name', 'Cust .Name',
    '{Unclosed', '{}', '{ }', 'true', 'false', 'TRUE + 1', 'null', 'NULL', 'Null == null',
  ],
  limits: [
    '(((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((1)))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))',
    '((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((1))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))',
    '(((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((1)))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))',
    '------------------------------------------------------------------------------------------------------------------------------------------------------1',
    '----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------1',
    '1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1',
    '1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1',
    'Len(Replace(Replace(Replace(Replace(Replace(Replace(Replace("a","a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"))',
    'Len(Replace(Replace(Replace(Replace(Replace(Replace(Replace(Replace("a","a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"),"a","aaaaaaaaaa"))',
    'Len(Replace("abc", "", "xy"))',
    'Len(Replace("", "", "xy"))',
    'Replace("a-b-c", "-", "+")',
    'IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, 1, 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2)',
    'IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, IIf(1, 1, 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2), 2)',
  ],
  culture: [
    'FormatNumber(1234567.891, "#,##0.00", "en-IN")', 'FormatNumber(1234567.891, "#,##0.00", "bn")', 'FormatNumber(-1234567.5, "#,##0.00", "de")', 'FormatNumber(1234567.5, "#,##0.00", "fr")',
    'FormatNumber(123, "#,##0", "en-IN")', 'FormatNumber(1234, "#,##0", "en-IN")', 'FormatNumber(12345, "#,##0", "en-IN")', 'FormatNumber(100000, "#,##0", "en-IN")', 'FormatNumber(12345678901, "#,##0", "en-IN")',
    'FormatNumber(1234567.891, "0.00", "de")', 'FormatNumber(0.5, "0.0", "hi")', 'FormatNumber(1e21, "0.00", "de")', 'FormatNumber("abc", "0", "de")', 'FormatNumber(1234.5, "#,##0.00", "xx")', 'FormatNumber(1234.5, "#,##0.00", "BN_bd")',
    'FormatCurrency(1234567.5, "#,##0.00", "BDT", "bn")', 'FormatCurrency(1234567.5, "#,##0.00", "EUR", "de")', 'FormatCurrency(99.5, "#,##0.00", "INR", "en-IN")', 'FormatCurrency(99.5, "#,##0.00", "XYZ")', 'FormatCurrency(99.5, "#,##0.00", "kr", "fr")',
    'FormatCurrency(99.5)', 'FormatCurrency(-99.5, "#,##0.00", null, "de")', 'FormatCurrency(99.5, "0", "USD", "ja")',
    'FormatDate("2026-03-05T14:07:09Z", "dddd, d MMMM yyyy", "bn")', 'FormatDate("2026-03-05T14:07:09Z", "ddd d MMM yy h:mm tt")', 'FormatDate("2026-03-05T14:07:09Z", "yyyy-MM-dd \'at\' HH:mm:ss", "hi")',
    'FormatDate("2026-03-05T14:07:09Z", "dddd d MMMM yyyy", "fr")', 'FormatDate("2026-03-05T14:07:09Z", "dddd d MMMM yyyy", "de")', 'FormatDate("2026-03-05T00:07:09Z", "hh:mm tt")', 'FormatDate("2026-03-05T12:07:09Z", "h:mm tt")',
    'FormatDate("2026-03-05", "dd/MM/yyyy")', 'FormatDate("2026-03-05", "d/M/yyyy")', 'FormatDate("2026-03-05", "MMMM")', 'FormatDate("2026-03-05", "MMMMM")', 'FormatDate("2026-03-05", "ddddd")', 'FormatDate("2026-03-05", "yyy")', 'FormatDate("2026-03-05", "y")',
    'FormatDate("2026-03-05", "\'unclosed")', 'FormatDate("2026-03-05", "\'\'")', 'FormatDate("2026-03-05", "H:m:s")', 'FormatDate("2026-12-25", "dd MM yy")', 'FormatDate("2026-01-05", "MMM dd")', 'FormatDate("2026-01-05", "yyyy yyyy")', 'FormatDate("2026-01-05T08:09:07", "mm:ss")',
    'FormatDate("2026-03-05", "dddd", "xx")', 'FormatDate("0099-01-01", "yyyy-yy")', 'FormatDate("bad", "yyyy", "bn")', 'FormatDate(null, "yyyy", "bn")',
    'FormatDate(Now(), "yyyy-MM-dd HH:mm")', 'FormatDate(Today(), "yyyy-MM-dd")', 'Now()', 'Today()', 'FormatDate(Now(), "dddd d MMMM yyyy, h:mm tt")', 'FormatCurrency(1234.5)', 'FormatNumber(1234.5, "#,##0.00")', '{FormatDate(Now(), "d MMM yyyy")}',
    'FormatDate(ToTimeZone(Now(), "America/Los_Angeles"), "yyyy-MM-dd HH:mm")',
    'ToTimeZone(null, "UTC")', 'ToTimeZone("bad", "UTC")', 'ToTimeZone("2026-01-01")', 'ToTimeZone("2026-01-01", null)', 'ToTimeZone("2026-01-01", "Asia/Dhaka")', 'ToTimeZone("2026-01-01T23:30:00Z", "+06:00")',
    'ToTimeZone("2026-01-15T12:00:00Z", "Asia/Dhaka")', 'ToTimeZone("2026-07-15T12:00:00Z", "Asia/Dhaka")', 'ToTimeZone("2026-01-15T12:00:00Z", "Asia/Kolkata")', 'ToTimeZone("2026-07-15T12:00:00Z", "Asia/Kolkata")',
    'ToTimeZone("2026-01-15T12:00:00Z", "America/New_York")', 'ToTimeZone("2026-07-15T12:00:00Z", "America/New_York")', 'ToTimeZone("2026-03-08T06:59:00Z", "America/New_York")', 'ToTimeZone("2026-03-08T07:00:00Z", "America/New_York")',
    'ToTimeZone("2026-11-01T05:59:00Z", "America/New_York")', 'ToTimeZone("2026-11-01T06:00:00Z", "America/New_York")', 'ToTimeZone("2026-03-29T00:59:00Z", "America/New_York")', 'ToTimeZone("2026-03-29T01:00:00Z", "America/New_York")',
    'ToTimeZone("2026-10-25T00:59:00Z", "America/New_York")', 'ToTimeZone("2026-10-25T01:00:00Z", "America/New_York")', 'ToTimeZone("2026-04-04T15:59:00Z", "America/New_York")', 'ToTimeZone("2026-04-04T16:00:00Z", "America/New_York")',
    'ToTimeZone("2026-10-03T15:59:00Z", "America/New_York")', 'ToTimeZone("2026-10-03T16:00:00Z", "America/New_York")', 'ToTimeZone("2026-04-04T13:59:00Z", "America/New_York")', 'ToTimeZone("2026-04-04T14:00:00Z", "America/New_York")',
    'ToTimeZone("2026-09-26T13:59:00Z", "America/New_York")', 'ToTimeZone("2026-09-26T14:00:00Z", "America/New_York")', 'ToTimeZone("2026-01-15T12:00:00Z", "America/Chicago")', 'ToTimeZone("2026-07-15T12:00:00Z", "America/Chicago")',
    'ToTimeZone("2026-03-08T06:59:00Z", "America/Chicago")', 'ToTimeZone("2026-03-08T07:00:00Z", "America/Chicago")', 'ToTimeZone("2026-11-01T05:59:00Z", "America/Chicago")', 'ToTimeZone("2026-11-01T06:00:00Z", "America/Chicago")',
    'ToTimeZone("2026-03-29T00:59:00Z", "America/Chicago")', 'ToTimeZone("2026-03-29T01:00:00Z", "America/Chicago")', 'ToTimeZone("2026-10-25T00:59:00Z", "America/Chicago")', 'ToTimeZone("2026-10-25T01:00:00Z", "America/Chicago")',
    'ToTimeZone("2026-04-04T15:59:00Z", "America/Chicago")', 'ToTimeZone("2026-04-04T16:00:00Z", "America/Chicago")', 'ToTimeZone("2026-10-03T15:59:00Z", "America/Chicago")', 'ToTimeZone("2026-10-03T16:00:00Z", "America/Chicago")',
    'ToTimeZone("2026-04-04T13:59:00Z", "America/Chicago")', 'ToTimeZone("2026-04-04T14:00:00Z", "America/Chicago")', 'ToTimeZone("2026-09-26T13:59:00Z", "America/Chicago")', 'ToTimeZone("2026-09-26T14:00:00Z", "America/Chicago")',
    'ToTimeZone("2026-01-15T12:00:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-07-15T12:00:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-03-08T06:59:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-03-08T07:00:00Z", "America/Los_Angeles")',
    'ToTimeZone("2026-11-01T05:59:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-11-01T06:00:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-03-29T00:59:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-03-29T01:00:00Z", "America/Los_Angeles")',
    'ToTimeZone("2026-10-25T00:59:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-10-25T01:00:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-04-04T15:59:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-04-04T16:00:00Z", "America/Los_Angeles")',
    'ToTimeZone("2026-10-03T15:59:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-10-03T16:00:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-04-04T13:59:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-04-04T14:00:00Z", "America/Los_Angeles")',
    'ToTimeZone("2026-09-26T13:59:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-09-26T14:00:00Z", "America/Los_Angeles")', 'ToTimeZone("2026-01-15T12:00:00Z", "Europe/London")', 'ToTimeZone("2026-07-15T12:00:00Z", "Europe/London")',
    'ToTimeZone("2026-03-08T06:59:00Z", "Europe/London")', 'ToTimeZone("2026-03-08T07:00:00Z", "Europe/London")', 'ToTimeZone("2026-11-01T05:59:00Z", "Europe/London")', 'ToTimeZone("2026-11-01T06:00:00Z", "Europe/London")',
    'ToTimeZone("2026-03-29T00:59:00Z", "Europe/London")', 'ToTimeZone("2026-03-29T01:00:00Z", "Europe/London")', 'ToTimeZone("2026-10-25T00:59:00Z", "Europe/London")', 'ToTimeZone("2026-10-25T01:00:00Z", "Europe/London")',
    'ToTimeZone("2026-04-04T15:59:00Z", "Europe/London")', 'ToTimeZone("2026-04-04T16:00:00Z", "Europe/London")', 'ToTimeZone("2026-10-03T15:59:00Z", "Europe/London")', 'ToTimeZone("2026-10-03T16:00:00Z", "Europe/London")',
    'ToTimeZone("2026-04-04T13:59:00Z", "Europe/London")', 'ToTimeZone("2026-04-04T14:00:00Z", "Europe/London")', 'ToTimeZone("2026-09-26T13:59:00Z", "Europe/London")', 'ToTimeZone("2026-09-26T14:00:00Z", "Europe/London")',
    'ToTimeZone("2026-01-15T12:00:00Z", "Europe/Berlin")', 'ToTimeZone("2026-07-15T12:00:00Z", "Europe/Berlin")', 'ToTimeZone("2026-03-08T06:59:00Z", "Europe/Berlin")', 'ToTimeZone("2026-03-08T07:00:00Z", "Europe/Berlin")',
    'ToTimeZone("2026-11-01T05:59:00Z", "Europe/Berlin")', 'ToTimeZone("2026-11-01T06:00:00Z", "Europe/Berlin")', 'ToTimeZone("2026-03-29T00:59:00Z", "Europe/Berlin")', 'ToTimeZone("2026-03-29T01:00:00Z", "Europe/Berlin")',
    'ToTimeZone("2026-10-25T00:59:00Z", "Europe/Berlin")', 'ToTimeZone("2026-10-25T01:00:00Z", "Europe/Berlin")', 'ToTimeZone("2026-04-04T15:59:00Z", "Europe/Berlin")', 'ToTimeZone("2026-04-04T16:00:00Z", "Europe/Berlin")',
    'ToTimeZone("2026-10-03T15:59:00Z", "Europe/Berlin")', 'ToTimeZone("2026-10-03T16:00:00Z", "Europe/Berlin")', 'ToTimeZone("2026-04-04T13:59:00Z", "Europe/Berlin")', 'ToTimeZone("2026-04-04T14:00:00Z", "Europe/Berlin")',
    'ToTimeZone("2026-09-26T13:59:00Z", "Europe/Berlin")', 'ToTimeZone("2026-09-26T14:00:00Z", "Europe/Berlin")', 'ToTimeZone("2026-01-15T12:00:00Z", "Europe/Paris")', 'ToTimeZone("2026-07-15T12:00:00Z", "Europe/Paris")',
    'ToTimeZone("2026-03-08T06:59:00Z", "Europe/Paris")', 'ToTimeZone("2026-03-08T07:00:00Z", "Europe/Paris")', 'ToTimeZone("2026-11-01T05:59:00Z", "Europe/Paris")', 'ToTimeZone("2026-11-01T06:00:00Z", "Europe/Paris")',
    'ToTimeZone("2026-03-29T00:59:00Z", "Europe/Paris")', 'ToTimeZone("2026-03-29T01:00:00Z", "Europe/Paris")', 'ToTimeZone("2026-10-25T00:59:00Z", "Europe/Paris")', 'ToTimeZone("2026-10-25T01:00:00Z", "Europe/Paris")',
    'ToTimeZone("2026-04-04T15:59:00Z", "Europe/Paris")', 'ToTimeZone("2026-04-04T16:00:00Z", "Europe/Paris")', 'ToTimeZone("2026-10-03T15:59:00Z", "Europe/Paris")', 'ToTimeZone("2026-10-03T16:00:00Z", "Europe/Paris")',
    'ToTimeZone("2026-04-04T13:59:00Z", "Europe/Paris")', 'ToTimeZone("2026-04-04T14:00:00Z", "Europe/Paris")', 'ToTimeZone("2026-09-26T13:59:00Z", "Europe/Paris")', 'ToTimeZone("2026-09-26T14:00:00Z", "Europe/Paris")',
    'ToTimeZone("2026-01-15T12:00:00Z", "Australia/Sydney")', 'ToTimeZone("2026-07-15T12:00:00Z", "Australia/Sydney")', 'ToTimeZone("2026-03-08T06:59:00Z", "Australia/Sydney")', 'ToTimeZone("2026-03-08T07:00:00Z", "Australia/Sydney")',
    'ToTimeZone("2026-11-01T05:59:00Z", "Australia/Sydney")', 'ToTimeZone("2026-11-01T06:00:00Z", "Australia/Sydney")', 'ToTimeZone("2026-03-29T00:59:00Z", "Australia/Sydney")', 'ToTimeZone("2026-03-29T01:00:00Z", "Australia/Sydney")',
    'ToTimeZone("2026-10-25T00:59:00Z", "Australia/Sydney")', 'ToTimeZone("2026-10-25T01:00:00Z", "Australia/Sydney")', 'ToTimeZone("2026-04-04T15:59:00Z", "Australia/Sydney")', 'ToTimeZone("2026-04-04T16:00:00Z", "Australia/Sydney")',
    'ToTimeZone("2026-10-03T15:59:00Z", "Australia/Sydney")', 'ToTimeZone("2026-10-03T16:00:00Z", "Australia/Sydney")', 'ToTimeZone("2026-04-04T13:59:00Z", "Australia/Sydney")', 'ToTimeZone("2026-04-04T14:00:00Z", "Australia/Sydney")',
    'ToTimeZone("2026-09-26T13:59:00Z", "Australia/Sydney")', 'ToTimeZone("2026-09-26T14:00:00Z", "Australia/Sydney")', 'ToTimeZone("2026-01-15T12:00:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-07-15T12:00:00Z", "Pacific/Auckland")',
    'ToTimeZone("2026-03-08T06:59:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-03-08T07:00:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-11-01T05:59:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-11-01T06:00:00Z", "Pacific/Auckland")',
    'ToTimeZone("2026-03-29T00:59:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-03-29T01:00:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-10-25T00:59:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-10-25T01:00:00Z", "Pacific/Auckland")',
    'ToTimeZone("2026-04-04T15:59:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-04-04T16:00:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-10-03T15:59:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-10-03T16:00:00Z", "Pacific/Auckland")',
    'ToTimeZone("2026-04-04T13:59:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-04-04T14:00:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-09-26T13:59:00Z", "Pacific/Auckland")', 'ToTimeZone("2026-09-26T14:00:00Z", "Pacific/Auckland")',
    'ToTimeZone("2026-01-15T12:00:00Z", "Asia/Tokyo")', 'ToTimeZone("2026-07-15T12:00:00Z", "Asia/Tokyo")', 'ToTimeZone("2026-01-15T12:00:00Z", "UTC")', 'ToTimeZone("2026-07-15T12:00:00Z", "UTC")',
    'ToTimeZone("2026-01-15T12:00:00Z", "UTC+5:30")', 'ToTimeZone("2026-07-15T12:00:00Z", "UTC+5:30")', 'ToTimeZone("2026-01-15T12:00:00Z", "GMT-03:00")', 'ToTimeZone("2026-07-15T12:00:00Z", "GMT-03:00")',
    'ToTimeZone("2026-01-15T12:00:00Z", "+0545")', 'ToTimeZone("2026-07-15T12:00:00Z", "+0545")', 'ToTimeZone("2026-01-15T12:00:00Z", "-0230")', 'ToTimeZone("2026-07-15T12:00:00Z", "-0230")',
    'ToTimeZone("2026-01-15T12:00:00Z", "+5")', 'ToTimeZone("2026-07-15T12:00:00Z", "+5")', 'ToTimeZone("2026-01-15T12:00:00Z", "+12")', 'ToTimeZone("2026-07-15T12:00:00Z", "+12")',
    'ToTimeZone("2026-01-15T12:00:00Z", "+530")', 'ToTimeZone("2026-07-15T12:00:00Z", "+530")', 'ToTimeZone("2026-01-15T12:00:00Z", "Mars/Olympus")', 'ToTimeZone("2026-07-15T12:00:00Z", "Mars/Olympus")',
    'ToTimeZone("2026-01-15T12:00:00Z", "")', 'ToTimeZone("2026-07-15T12:00:00Z", "")', 'ToTimeZone("2026-01-15T12:00:00Z", "+25:00")', 'ToTimeZone("2026-07-15T12:00:00Z", "+25:00")',
    'ToTimeZone("2026-01-15T12:00:00Z", "Z")', 'ToTimeZone("2026-07-15T12:00:00Z", "Z")'
  ],
  culture_ctx: [
    ['FormatDate(Now(), "yyyy-MM-dd HH:mm")', 'dhaka'], ['FormatDate(Today(), "yyyy-MM-dd")', 'dhaka'], ['Now()', 'dhaka'], ['Today()', 'dhaka'], ['FormatDate(Now(), "dddd d MMMM yyyy, h:mm tt")', 'dhaka'],
    ['FormatNumber(1234567.891, "#,##0.00")', 'dhaka'], ['FormatCurrency(1234567.891)', 'dhaka'], ['FormatCurrency(1234567.891, "#,##0")', 'dhaka'], ['FormatCurrency(5, "0.00", "USD")', 'dhaka'], ['FormatCurrency(5, "0.00", null, "en")', 'dhaka'],
    ['FormatDate("2026-03-05T18:30:00Z", "d MMM yyyy")', 'dhaka'], ['{FormatDate(Now(), "dd MMM yyyy")} {FormatNumber(1234.5, "#,##0.00")}', 'dhaka'],
    ['FormatNumber(1234567.891, "#,##0.00")', 'india'], ['FormatCurrency(1234567.891)', 'india'], ['FormatDate(Now(), "yyyy-MM-dd HH:mm:ss")', 'india'], ['Today()', 'india'], ['FormatNumber(-9876543.21, "#,##0.0")', 'india'],
    ['FormatDate(Now(), "ddd, d MMM yyyy h:mm tt")', 'newyork'], ['FormatDate(Today(), "yyyy-MM-dd")', 'newyork'], ['FormatCurrency(1234.5)', 'newyork'], ['FormatDate(DateAdd("d", 1, Now()), "yyyy-MM-dd")', 'newyork'],
    ['FormatNumber(1234567.891, "#,##0.00")', 'german'], ['FormatCurrency(1234567.891)', 'german'], ['FormatDate(Now(), "dddd d MMMM yyyy HH:mm")', 'german'], ['FormatCurrency(2, "0.00", "GBP", "en")', 'german'],
    ['FormatDate(Now(), "yyyy-MM-dd HH:mm")', 'badzone'], ['FormatNumber(1234.5, "#,##0.00")', 'badzone'], ['FormatCurrency(1234.5)', 'badzone'], ['Today()', 'badzone'], ['FormatDate(Now(), "dddd")', 'badzone'],
  ],
  fields_ctx: [
    ['Name', 'nullrow'], ['{Name}', 'nullrow'], ['Parameters.Min', 'nullrow'], ['Groups.Region', 'empty'], ['{?Min}', 'empty'], ['Variables.v1', 'empty'],
    ['PageNum()', 'empty'], ['TotalPages()', 'empty'], ['ReportName()', 'empty'], ['Sum(Amount)', 'empty'], ['Count()', 'empty'], ['Name', 'empty'],
  ],
  aggregates: [
    'Sum(Amount)', 'Sum({Amount})', 'Sum(Qty)', 'Sum(Missing)', 'Sum(Cust.Name)', 'Avg(Amount)', 'Average(Qty)', 'Avg(Missing)', 'Count()', 'Count(Amount)', 'Count(Note)', 'Count(Missing)', 'Count(Cust.City)',
    'DistinctCount(Region)', 'DistinctCount(Amount)', 'DistinctCount(Note)', 'DistinctCount(Missing)', 'Min(Amount)', 'Max(Amount)', 'Min(Missing)', 'Max(Missing)', 'Min(Qty)', 'Max(Qty)',
    'RunningSum(Amount)', 'RunningCount()', 'RunningAvg(Amount)', 'Stdev(Qty)', 'Variance(Qty)', 'Stdev(Missing)', 'Variance(Missing)', 'Median(Qty)', 'Median(Amount)', 'Median(Missing)',
    'SumIf(Region == "N", Amount)', 'CountIf(Region == "N")', 'CountIf(Qty > 2)', 'CountIf(Missing)', 'SumIf(Qty > 100, Amount)', 'SumIf(Flag, Qty)',
    'PercentOf(Sum(Amount), "N")', 'PercentOf(Sum(Amount), "report")', 'PercentOf(Sum(Amount))', 'PercentOf(Sum(Amount), "nosuchscope")', 'PercentOf(Sum(Missing), "report")', 'PercentOf(5, "report")', 'PercentOf(Count(), "N")',
    'NthLargest(1, Amount)', 'NthLargest(2, Amount)', 'NthLargest(99, Amount)', 'NthLargest(0, Amount)', 'NthLargest(1.5, Amount)', 'NthSmallest(1, Amount)', 'NthSmallest(2, Qty)', 'NthSmallest(-1, Qty)',
    'WeightedAvg(Amount, Qty)', 'WeightedAvg(Qty, Qty)', 'WeightedAvg(Missing, Qty)', 'Sum(1 + 1)', 'Sum()', 'Count(1)', 'DistinctCount()', 'Sum(Amount) / Count()', 'Sum(Amount) + Sum(Qty)', 'Round(Avg(Amount), 2)',
  ],
  aggregates_ctx: [
    ['Sum(Amount)', 'norows'], ['Count()', 'norows'], ['Avg(Amount)', 'norows'], ['Min(Amount)', 'norows'], ['Median(Amount)', 'norows'], ['Stdev(Amount)', 'norows'], ['PercentOf(Sum(Amount), "report")', 'norows'],
    ['WeightedAvg(Amount, Qty)', 'norows'], ['NthLargest(1, Amount)', 'norows'], ['Sum(Amount)', 'empty'], ['CountIf(1)', 'empty'],
  ],
  numbers: [
    'Round(2.5)', 'Round(3.5)', 'Round(-2.5)', 'Round(-3.5)', 'Round(1.005, 2)', 'Round(2.675, 2)', 'Round(1234.5678, 2)', 'Round(1234.5678, -2)', 'Round(0.49999999999999994)', 'Round(5, 0)', 'Round("x")', 'Round(1.45, 1)', 'Round(8.345, 2)', 'Round(-0.4)', 'Round(0.5)', 'Round(-0.5)', 'Round(1e21)', 'Round(123.456, 1)', 'Round(10.235, 2)', 'Round(123456.789, -3)', 'Round(123456.789, -5)', 'Round(0.123456789, 5)', 'Round(0.000123456, 6)', 'Round(1.55, 1.9)', 'Round(1.55, -0.5)', 'Round(1234, -1.9)', 'Round(7, 1e400)', 'Round(7, -1e400)', 'Round(7, 308)', 'Round(7, 309)', 'Round(7, 22)', 'Round(7, -22)', 'Round(7, 23)', 'Round(5.5, null)', 'Round(2.5, "x")', 'Round(-1234.5678, 3)', 'Round(99.99, 0)',
    'Floor(2.7)', 'Floor(-2.2)', 'Floor(null)', 'Ceil(2.1)', 'Ceiling(-2.7)', 'Abs(-5)', 'Abs("x")', 'Abs(null)', 'Min2(3, 1, 2)', 'Max2(3, 1, 2)', 'Min2()', 'Max2()', 'Min2(1, "x")', 'Least(2, 1)', 'Greatest(2, 9)', 'Min2(-0, 0)',
    'FormatNumber(1234567.891)', 'FormatNumber(1234567.891, "#,##0.00")', 'FormatNumber(1234567.891, "#,##0")', 'FormatNumber(1234567.891, "0.0")', 'FormatNumber(0.125, "0.00")', 'FormatNumber(2.5, "0")', 'FormatNumber(3.5, "0")', 'FormatNumber(1.005, "0.00")', 'FormatNumber(-1234.5, "#,##0.00")', 'FormatNumber(-0.001, "0.00")', 'FormatNumber(0, "#,##0.00")', 'FormatNumber(999.995, "0.00")',
    'FormatNumber(1e21, "0.00")', 'FormatNumber("abc")', 'FormatNumber(null)', 'FormatNumber(12, "000.000")', 'FormatNumber(1234, "#,###")', 'FormatNumber(1234.5, "#.#")', 'Format(1234.5)', 'FormatNumber(123456789, "#,##0")', 'FormatNumber(0.5, "0.")', 'FormatNumber(1234.5678, "#,##0.0000")', 'FormatNumber(0.045, "0.00")', 'FormatNumber(0.075, "0.00")', 'FormatNumber(1.255, "0.00")',
    'FormatNumber(5e-7, "0.000000")', 'FormatNumber(123456789012345678, "0")', 'FormatNumber(1/0, "0.00")',
    'NumberToWords(0)', 'NumberToWords(7)', 'NumberToWords(13)', 'NumberToWords(21)', 'NumberToWords(100)', 'NumberToWords(101)', 'NumberToWords(1000)', 'NumberToWords(1234)', 'NumberToWords(100000)', 'NumberToWords(1234567)', 'NumberToWords(1000000)', 'NumberToWords(1000001)', 'NumberToWords(123456789012)', 'NumberToWords(999999999999999)', 'NumberToWords(1e15)', 'NumberToWords(-45)', 'NumberToWords(-0.4)', 'NumberToWords(-0)',
    'NumberToWords(12.5)', 'NumberToWords(0.05)', 'NumberToWords(3.14159)', 'NumberToWords(2.9999999)', 'NumberToWords(0.0000004)', 'NumberToWords("x")', 'NumberToWords(null)', 'NumberToWords(1/0)', 'NumberToWords(Amount)', 'NumberToWords()',
    'NumberToWords(123456, "en-in")', 'NumberToWords(12345678, "EN-IN")', 'NumberToWords(1234567890123, "en-in")', 'NumberToWords(100000, "en-in")', 'NumberToWords(10000000, "en-in")', 'NumberToWords(99, "en-in")', 'NumberToWords(1234.5, "en", "Dollar", "Cent")', 'NumberToWords(1234.5, "en-in", "Taka", "Paisa")', 'NumberToWords(1234.005, "en", "Taka")', 'NumberToWords(0.99, "en", "Taka", "Paisa")', 'NumberToWords(0.995, "en", "Taka", "Paisa")', 'NumberToWords(9.999, "en", "Taka", "Paisa")', 'NumberToWords(5, "en", "Taka", "Paisa")', 'NumberToWords(-5.25, "en", "Taka", "Paisa")', 'NumberToWords(7, "xx")', 'NumberToWords(7, null)', 'NumberToWords(7, "en", null)',
    'NumberToWords(0, "bn")', 'NumberToWords(5, "bn")', 'NumberToWords(25, "bn")', 'NumberToWords(99, "bn")', 'NumberToWords(100, "bn")', 'NumberToWords(125, "bn")', 'NumberToWords(1000, "bn")', 'NumberToWords(12345, "bn")', 'NumberToWords(100000, "bn")', 'NumberToWords(1234567, "bn")', 'NumberToWords(250000000, "bn")', 'NumberToWords(123456789, "bn")', 'NumberToWords(-72, "bn")', 'NumberToWords(12.5, "bn")', 'NumberToWords(1234.5, "bn", "টাকা", "পয়সা")', 'NumberToWords(1234, "bn-BD")', 'NumberToWords(1234, "BN", "টাকা")',
    'NumberToWords(1, "bn") + NumberToWords(2, "en")', 'NumberToWords(Amount, "en", "Taka", "Paisa")',
    'FormatCurrency(1234.5)', 'FormatCurrency(1234.5, "#,##0.00", "৳")', 'FormatCurrency(-5, "0.00", "")', 'FormatCurrency(-5)', 'FormatCurrency(0.005)', 'FormatCurrency("x")',
  ],
  dates: [
    'Year("2026-01-31")', 'Month("2026-01-31")', 'Day("2026-01-31")', 'Hour("2026-01-31T10:30:00")', 'Minute("2026-01-31T10:30:00")', 'Year(D)', 'Month(D)', 'Day(D)', 'Hour(D)',
    'Year("2026")', 'Month("2026-07")', 'Day("2026-07")', 'Year("2026-02-30")', 'Year("2026-05-05+06:00")', 'Year("2026-05-05Z")', 'Year("2026-05-05:00")', 'Hour("2026T10:00")', 'Month("2026-05T10:00:00Z")', 'Day("2026-05-5")', 'Minute("2026-05-05T10:07:00.9")', 'Hour("2026-05-05T10:00:00+24:00")', 'Hour("2026-05-05T10:00:00+05:60")', 'Hour("2026-05-05t10:00:00")', 'Hour("2026-05-05T1:00:00")', 'Hour("2026-05-05T10")', 'Year("20260505")', 'Year("+002026-05-05")', 'Year("2026-13-01")', 'Year("bad")', 'Year(null)', 'Year(NoSuchField)', 'Year(true)', 'Year(0)', 'Year(1e12)', 'Year(1e16)', 'Year("")', 'Year(" 2026-05-05 ")',
    'Hour("2026-05-05T10:00:00+06:00")', 'Day("2026-05-05T23:00:00-05:00")', 'Hour("2026-05-05 08:15")', 'Hour("2026-05-05T08:15:30.5")', 'Minute("2026-05-05T08:15:30.123456789Z")', 'Hour("2026-05-05T24:00:00")', 'Hour("2026-05-05T10:00:00+0600")', 'Year("Jan 5 2026")', 'Year("01/05/2026")',
    'Year("2024-02-29")', 'Year("2023-02-29")', 'Day("2024-02-29")', 'Year("0099-01-01")', 'Year("0000-02-29")', 'Year("0004-02-29")', 'Year("0100-02-29")', 'Year("1900-02-29")', 'Year("2000-02-29")', 'Month("0000-12-31T23:59:59Z")', 'Day("0000-02-29T12:00:00+01:00")', 'DateAdd("y", 1, "0000-02-29")', 'FormatDate("0000-01-01", "yyyy")', 'FormatDate(-62198755200000, "yyyy-MM-dd")', 'ToString(-62198755200000)', 'Year(8.64e15)', 'Year(8.64e15 + 1)', 'Year(-8.64e15)', 'Year(-8.64e15 - 1)', 'Year(1.9)', 'Year(-1.9)', 'Year(0 / 0)', 'Year("1969-12-31T23:59:59Z")', 'Year(-1)',
    'Today()', 'Now()', 'Year(Today())', 'Month(Now())', 'Hour(Now())', 'Minute(Now())', 'Today() + 0', 'Now() - Today()', 'Today() + "x"',
    'DateAdd("d", 1, "2026-01-31")', 'DateAdd("d", -31, "2026-01-31")', 'DateAdd("d", 0.9, "2026-01-31")', 'DateAdd("d", -0.9, "2026-01-31")', 'DateAdd("day", 365, "2026-01-31")',
    'DateAdd("m", 1, "2026-01-31")', 'DateAdd("m", 1, "2026-03-31")', 'DateAdd("m", -1, "2026-03-31")', 'DateAdd("m", 12, "2026-01-31")', 'DateAdd("m", 13, "2026-01-31")', 'DateAdd("m", -13, "2026-01-31")', 'DateAdd("month", 1, "2024-01-31")', 'DateAdd("m", 1.7, "2026-01-31")',
    'DateAdd("y", 1, "2024-02-29")', 'DateAdd("yyyy", 1, "2026-05-05")', 'DateAdd("y", -1, "2024-02-29")', 'DateAdd("h", 5, "2026-01-31T22:00:00")', 'DateAdd("h", 1.5, "2026-01-31T22:00:00")', 'DateAdd("h", -1.5, "2026-01-31T22:00:00")', 'DateAdd("h", -30, "2026-01-31T22:00:00")',
    'DateAdd("mi", 90, "2026-01-31T22:00:00")', 'DateAdd("min", -1, "2026-01-01T00:00:00")', 'DateAdd("minute", 0.5, "2026-01-01T00:00:00")', 'DateAdd("q", 1, "2026-01-31")', 'DateAdd("d", "x", "2026-01-31")', 'DateAdd("d", 1, "bad")', 'DateAdd("D", 1, "2026-01-31")', 'DateAdd(null, 1, "2026-01-31")',
    'DateAdd("d", 1e9, "2026-01-31")', 'DateAdd("y", 1e6, "2026-01-31")', 'DateAdd("d", 1, 0)', 'DateAdd("h", 1, Now())', 'DateAdd("d", 1, Today())', 'DateAdd("m", 1, Today())',
    'DateDiff("d", "2026-01-01", "2026-03-01")', 'DateDiff("d", "2026-03-01", "2026-01-01")', 'DateDiff("d", "2026-01-01T12:00:00", "2026-01-02T11:59:59")', 'DateDiff("h", "2026-01-01", "2026-01-02")', 'DateDiff("m", "2026-01-01", "2026-01-02")', 'DateDiff("month", "2026-01-01", "2026-03-01")',
    'DateDiff("s", "2026-01-01", "2026-01-02")', 'DateDiff("x", "2026-01-01T00:00:00", "2026-01-01T00:00:01.9")', 'DateDiff("d", "bad", "2026-01-01")', 'DateDiff("d", null, "2026-01-01")', 'DateDiff("D", Today(), Now())', 'DateDiff("d", "2026-01-01", "2026-01-01")',
    'FormatDate("2026-01-05")', 'FormatDate("2026-01-05T08:09:07", "dd/MM/yyyy HH:mm:ss")', 'FormatDate("2026-01-05", "yy")', 'FormatDate("2026-01-05", "yyyy yyyy")', 'FormatDate("2026-01-05T08:09:07", "HH:mm")', 'FormatDate("2026-01-05T08:09:07", "mm:ss")', 'FormatDate("2026-01-05", "MM")', 'FormatDate("2026-01-05", "MMM dd")',
    'FormatDate("2026-01-05", "")', 'FormatDate("bad")', 'FormatDate("bad", "yyyy")', 'FormatDate(null)', 'FormatDate(NoSuchField)', 'FormatDate(Today())', 'FormatDate(Now(), "yyyy-MM-dd HH:mm:ss")', 'FormatDate("2026-12-25", "dd MM yy")', 'FormatDate(0)', 'FormatDate("0099-01-01", "yyyy-yy")', 'FormatDate("2026-01-05", "dd-dd")',
    'ToString(Parameters.Min)', 'ToString("2026-01-05")', 'ToString(Today() + 0)',
  ],
  misc: [
    'Unknown()', 'unknown(1, 2)', 'Sum', 'Sum(', 'Sum(Amount', 'Sum(Amount))', '1 +', '+', '()', '(1', '1)', '1 2', 'a b', '1 &', '1 | 2', '1 & 2', 'Name Name', '@x', '$y', 'x$y + 1', '€ + 1', '#', '"a" "b"', '1,2', 'IIf(1,2,)', 'IIf(,2)', ' ', '\t1\n+\n2 ',
    '1 ? 2', '1 ? 2 :', '? 1 : 2', 'Round(1,2,3,4)', 'Upper()', 'Len()', 'Len("a", "b")', 'In', 'Not', 'not', 'and', 'or', '1 and', 'or 1', 'not not 1', 'NOT 1', 'Not(1)', 'AND(1, 2)', '1 AND 2', '1 Or 0', 'x.', '.x', '..', '1..2', '1.2.3.4', '0x10', '1e3 + 1',
    'NewId() == NewId()', 'Len(NewId()) > 0',
  ],
};

const cases: Record<string, unknown>[] = [];
for (const [group, list] of Object.entries(groups)) {
  for (const entry of list) {
    const [expr, ctxName] = Array.isArray(entry) ? entry : [entry, 'base'];
    const c = ctxs[ctxName]!();
    let expected: Record<string, unknown>;
    try { expected = encode(evaluate(expr, toEvalCtx(c))); } catch { expected = { t: 'error' }; }
    cases.push({ group, expr, ctx: ctxName, expected });
  }
}

const interps: [string, string][] = [
  ['Hello {Name}!', 'base'], ['{Name} - {Amount}', 'base'], ['Total: {Sum(Amount)}', 'base'], ['{?Min}', 'base'], ['n={?Min}', 'base'], ['{Missing}', 'base'], ['{ Name }', 'base'],
  ['no braces', 'base'], ['{{Name}}', 'base'], ['{Name', 'base'], ['Name}', 'base'], ['{}', 'base'], ['{ }', 'base'], ['{{x}', 'base'], ['{a}{b}', 'base'], ['{Today()}', 'base'], ['{Now()}', 'base'],
  ['{Note}', 'base'], ['{Flag}', 'base'], ['{1 + 2}', 'base'], ['{Name + "x"}', 'base'], ['{FormatNumber(Amount, "#,##0.00")}', 'base'], ['{FormatDate(D)}', 'base'],
  ['{IIf(Qty > 1, "many", "one")}', 'base'], ['{Unknown()}', 'base'], ['{Name}{Qty}{Region}', 'base'], ['{ ?Min }', 'base'], ['{Parameters.Min}', 'base'], ['a?b{Name}', 'base'],
  ['{Qty > 1 ?Min : 2}', 'base'], ['{1 ?Min}', 'base'], ['{?Min + ?Min}', 'base'], ['{?_x1}', 'base'], ['{?1}', 'base'], ['{?}', 'base'], ['{Cust.Name}', 'base'],
  ['{Today()}', 'empty'], ['{Name}', 'empty'], ['{Missing}', 'nullrow'], ['১{Name}২', 'base'], ['{😀}', 'base'], ['{{{Name}}}', 'base'],
];
for (const [text, ctxName] of interps) {
  const c = ctxs[ctxName]!();
  let expected: Record<string, unknown>;
  try { expected = { t: 'string', v: interpolate(text, toEvalCtx(c)) }; } catch { expected = { t: 'error' }; }
  cases.push({ group: 'interpolate', kind: 'interpolate', expr: text, ctx: ctxName, expected });
}

const out = {
  _comment: 'Generated by conformance/generate.ts from the TypeScript reference evaluator. Do not edit by hand.',
  contexts: Object.fromEntries(Object.entries(ctxs).map(([k, f]) => [k, f()])),
  cases,
};
writeFileSync(join(here, 'expressions.json'), JSON.stringify(out, null, 1) + '\n');

const errors = cases.filter(c => (c.expected as any).t === 'error').length;
console.log(`${cases.length} cases written (${errors} expected errors)`);
