import type { DataSourceDef, ReportDef } from './schema.ts';

export type Row = Record<string, unknown>;

export interface DataProvider {
  /** load rows for a data source; host apps can override for SQL/REST/etc. */
  load(ds: DataSourceDef, def: ReportDef, params: Record<string, unknown>): Promise<Row[]> | Row[];
}

/**
 * Default provider handles `inline` (embedded rows) and `memory`
 * (rows injected via memoryData map). SQL/REST/GraphQL need a host provider
 * or the report server.
 */
export class DefaultDataProvider implements DataProvider {
  private memoryData: Record<string, Row[]>;
  constructor(memoryData: Record<string, Row[]> = {}) { this.memoryData = memoryData; }

  load(ds: DataSourceDef): Row[] {
    switch (ds.type) {
      case 'inline': return ds.rows ?? [];
      case 'memory': {
        const rows = this.memoryData[ds.name];
        if (!rows) throw new Error(`memory data source '${ds.name}' has no rows supplied`);
        return rows;
      }
      default:
        throw new Error(
          `data source '${ds.name}' (type=${ds.type}) needs a host provider — ` +
          `pass one to render() options or run via report server`);
    }
  }
}

export async function resolveRows(
  def: ReportDef,
  provider: DataProvider,
  params: Record<string, unknown>
): Promise<Row[]> {
  const dsName = def.dataSource ?? def.dataSources[0]?.name;
  const ds = def.dataSources.find(d => d.name === dsName);
  if (!ds) throw new Error(`data source '${dsName}' not defined`);
  return provider.load(ds, def, params);
}
