import { APP_CONFIG } from '../config/app.config';
import { LINE_IDENTITY_COLORS } from '../constants/lineColors';
import { useLineDataStore, type LineStatus } from '../store/lineDataStore';
import { getSeverityRank } from '../utils/getSeverityColor';
import { pickWorstStatus } from '../utils/worstLineStatus';

const OVERGROUND_BRANCH_IDS = ['liberty', 'lioness', 'mildmay', 'suffragette', 'weaver', 'windrush'];

let inFlightLinePrefetch: Promise<void> | null = null;

/**
 * Fires immediately at app boot so TfL line statuses and the Vercel backend
 * warm up concurrently with splash/font loading on first install.
 */
export function prefetchLineStatuses(): Promise<void> {
  if (Object.keys(useLineDataStore.getState().lines).length > 0) {
    return Promise.resolve();
  }
  if (inFlightLinePrefetch) {
    return inFlightLinePrefetch;
  }

  inFlightLinePrefetch = (async () => {
    try {
      // Warm Vercel serverless backend in parallel without blocking TfL status fetch
      void fetch(`${APP_CONFIG.BACKEND_URL}/api/lines`, { cache: 'no-store' }).catch(() => {});

      const res = await fetch(
        'https://api.tfl.gov.uk/Line/Mode/tube,dlr,overground,elizabeth-line/Status'
      );
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data)) return;

      const storeLines: LineStatus[] = data.map((line: any) => {
        const worst = pickWorstStatus(line.lineStatuses);
        return {
          id: String(line.id ?? ''),
          name: String(line.name || line.id || ''),
          color: LINE_IDENTITY_COLORS[String(line.id ?? '')] || '#888',
          status: worst?.statusSeverityDescription ?? 'Good Service',
          status_severity: worst?.statusSeverity ?? 10,
          reason: worst?.reason,
        };
      });

      // Aggregate Overground branches into a single virtual 'overground' line
      if (!storeLines.some(l => l.id === 'overground')) {
        let worstBranch: LineStatus | null = null;
        let worstSeverityRank = -1;
        OVERGROUND_BRANCH_IDS.forEach(branchId => {
          const branchData = storeLines.find(l => l.id === branchId);
          if (branchData) {
            const rank = getSeverityRank(branchData.status_severity, branchData.status);
            if (rank > worstSeverityRank) {
              worstSeverityRank = rank;
              worstBranch = branchData;
            }
          }
        });
        storeLines.push(
          worstBranch
            ? {
                id: 'overground',
                name: 'London Overground',
                color: LINE_IDENTITY_COLORS.overground || '#EE7C0E',
                status: (worstBranch as LineStatus).status,
                status_severity: (worstBranch as LineStatus).status_severity,
                reason: (worstBranch as LineStatus).reason,
              }
            : {
                id: 'overground',
                name: 'London Overground',
                color: LINE_IDENTITY_COLORS.overground || '#EE7C0E',
                status: 'Good service',
                status_severity: 10,
              }
        );
      }

      if (storeLines.length > 0 && Object.keys(useLineDataStore.getState().lines).length === 0) {
        useLineDataStore.getState().setLines(storeLines);
      }
    } catch {
      // Non-fatal: individual screens fall back to their own fetch
    } finally {
      inFlightLinePrefetch = null;
    }
  })();

  return inFlightLinePrefetch;
}
