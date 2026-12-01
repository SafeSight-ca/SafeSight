import { reportRoute } from '@/lib/report-route';
import { checklistReport } from '@/lib/services/reports';

/** PDF of one checklist: every step and answer, photos, and the records failed steps made. */
export const GET = reportRoute((ctx, id, timeZone) => checklistReport(ctx, { runId: id, timeZone }));
