// A minimal report for the E2E test: one detail row, and a cascading parameter pair (Country -> City via
// dynamicValues) so the test exercises the same cascading-refresh machinery the .NET/Java viewers have.
import type { ReportDef } from '@rdnext/core';

export const report: ReportDef = {
  version: '1.0',
  name: 'E2E test report',
  dataSource: 'rows',
  dataSources: [{ name: 'rows', type: 'memory' }, { name: 'cities', type: 'memory' }],
  parameters: [
    { name: 'Country', type: 'string', prompt: 'Country', values: [{ label: 'Bangladesh', value: 'BD' }, { label: 'India', value: 'IN' }] },
    { name: 'City', type: 'string', prompt: 'City', dynamicValues: { source: 'cities', labelField: 'Name', valueField: 'Id', dependsOn: ['Country=CountryCode'] } },
  ],
  sections: {
    details: {
      height: 20,
      items: [{ type: 'text', x: 0, y: 0, width: 200, height: 16, text: '{Label}' }],
    },
  },
};

export const data = {
  rows: [{ Label: 'Row 1' }],
  cities: [
    { Id: 1, Name: 'Dhaka', CountryCode: 'BD' },
    { Id: 2, Name: 'Chittagong', CountryCode: 'BD' },
    { Id: 3, Name: 'Mumbai', CountryCode: 'IN' },
  ],
};
