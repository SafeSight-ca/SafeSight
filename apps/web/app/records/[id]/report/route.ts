import { reportRoute } from '@/lib/report-route';
import { recordReport } from '@/lib/services/reports';

/** PDF of one record: summary, photos, work and full history. */
export const GET = reportRoute((ctx, id, timeZone) => recordReport(ctx, { recordId: id, timeZone }));
