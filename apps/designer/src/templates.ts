import type { ReportDef } from '@rdnext/core';
import index from '../../../templates/index.json';
import invoice from '../../../templates/invoice.report.json';
import receipt from '../../../templates/receipt.report.json';
import payslip from '../../../templates/payslip.report.json';
import certificate from '../../../templates/certificate.report.json';
import idCard from '../../../templates/id-card.report.json';

export interface TemplateInfo { id: string; name: string; file: string; size: string; description: string; tags: string[]; }

const BY_FILE: Record<string, unknown> = {
  'invoice.report.json': invoice, 'receipt.report.json': receipt, 'payslip.report.json': payslip,
  'certificate.report.json': certificate, 'id-card.report.json': idCard,
};

/** the template gallery: name, size and description for the picker */
export const TEMPLATES: TemplateInfo[] = index as TemplateInfo[];

/** a fresh copy of a template's report definition, ready to load into the designer */
export function templateReport(t: TemplateInfo): ReportDef {
  return JSON.parse(JSON.stringify(BY_FILE[t.file])) as ReportDef;
}
