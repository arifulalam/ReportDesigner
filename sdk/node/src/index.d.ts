export class ReportError extends Error {}
export interface ReportRequest {
  report: object | string;
  parameters?: Record<string, unknown>;
  /** rows for `memory` data sources, by source name */
  data?: Record<string, object[]>;
  subreports?: Record<string, object | string>;
  /** clock for Today()/Now(); defaults to the current time */
  now?: string | Date;
  tier?: 'community' | 'pro' | 'enterprise';
  grants?: string[];
}
export interface DataSourceDef { name: string; type: string; connection?: string; query?: string; [k: string]: unknown }
export type DataSourceFn = (ds: DataSourceDef, params: Record<string, unknown>) => object[];
export class ReportEngine {
  constructor(options?: { dataSource?: DataSourceFn });
  dataSource: DataSourceFn | null;
  addFont(bytes: Uint8Array, family?: string | null): void;
  renderHtml(request: ReportRequest): string;
  renderPdf(request: ReportRequest): Buffer;
  /** Excel workbook (.xlsx) */
  renderXlsx(request: ReportRequest): Buffer;
  /** Word document (.docx) */
  renderDocx(request: ReportRequest): Buffer;
  /** ESC/POS bytes for a thermal receipt printer (code page 858; send them to the printer unchanged) */
  renderEscpos(request: ReportRequest): Buffer;
  /** Zebra ZPL II bytes for a label printer (one `^XA`...`^XZ` block per page) */
  renderZpl(request: ReportRequest): Buffer;
  /** Eltron/Zebra EPL2 bytes for a label printer (one `N`...`P1` block per page) */
  renderEpl(request: ReportRequest): Buffer;
  /** The value list of a query-backed or cascading parameter; `request.parameters` holds the values chosen so far */
  parameterOptions(request: ReportRequest, parameter: string): { label: string; value: unknown }[];
  /** CSV text (UTF-8, starts with a byte-order mark; numbers raw, dates ISO-8601) */
  renderCsv(request: ReportRequest): string;
  close(): void;
  [Symbol.dispose](): void;
}
export function featuresUsed(report: object | string, tier?: string | null): { used: string[]; unlicensed: { feature: string; tier: string }[] };
export function nativeVersion(): string;

/** a connection: object with prepare(sql).all(...values) (node:sqlite, better-sqlite3) or a synchronous (sql, values, names) => rows function using `?` placeholders */
export type SqlConnection = { prepare(sql: string): { all(...values: unknown[]): object[] } } | ((sql: string, values: unknown[], names: string[]) => object[]);
/** ready-made `dataSource` for `sql` sources; `@Name` binds report parameters, `connection` picks from the registry (first one is the default) */
export function sqlProvider(connections: Record<string, SqlConnection>): DataSourceFn;
/** rewrites `@Name` (outside quotes/comments) to `?`; returns the text and the names in order */
export function bindNamed(text: string, placeholder?: (index: number) => string): { text: string; names: string[] };

/** a connection: a base URL (a GET is made for you) or a synchronous (url, params) => rows function */
export type RestConnection = string | ((url: string, params: Record<string, unknown>) => object[]);
/** ready-made `dataSource` for `rest` sources; `@Name` in `query` is URL-encoded from report parameters, `connection` picks from the registry (first one is the default) */
export function restProvider(connections: Record<string, RestConnection>): DataSourceFn;

/** a connection: an endpoint URL (a POST of {query, variables} is made for you) or a synchronous (body: {query, variables}) => response function */
export type GraphqlConnection = string | ((body: { query: string; variables: Record<string, unknown> }) => object);
/** ready-made `dataSource` for `graphql` sources; `query` is the GraphQL query text, report parameters become GraphQL `variables`, `connection` picks from the registry (first one is the default) */
export function graphqlProvider(connections: Record<string, GraphqlConnection>): DataSourceFn;
