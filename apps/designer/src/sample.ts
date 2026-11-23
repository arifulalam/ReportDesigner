import type { ReportDef } from '@rdnext/core';
import request from '../../../sdk/fixtures/invoice-request.json';
import type { Rows } from './engine.ts';

/** The grouped invoice sample used by the conformance suite, with its data and subreport. */
export const SAMPLE = request as unknown as { report: ReportDef; data: Record<string, Rows>; parameters: Record<string, unknown>; subreports: Record<string, ReportDef> };
