// frontend/utils/worstLineStatus.ts
// ==============================================================================
// Single resolver for a TfL line carrying multiple concurrent statuses.
//
// Array order is meaningless and raw statusSeverity numbers are not ordered
// (9 < 20, 0 < 6). Every caller that consumes TfL `lineStatuses` must use this
// helper instead of `lineStatuses[0]`.
// ==============================================================================

import { getSeverityRank } from './getSeverityColor';

export type RawTflStatus = {
  statusSeverity?: number | null;
  statusSeverityDescription?: string | null;
  reason?: string | null;
};

export type WorstLineStatus = {
  statusSeverity: number;
  statusSeverityDescription: string;
  reason?: string;
};

export function pickWorstStatus(statuses: RawTflStatus[] | null | undefined): WorstLineStatus | null {
  if (!Array.isArray(statuses) || statuses.length === 0) return null;

  const normalised = statuses.map((status) => ({
    statusSeverity:
      typeof status?.statusSeverity === 'number' && Number.isFinite(status.statusSeverity)
        ? status.statusSeverity
        : 10,
    statusSeverityDescription: String(status?.statusSeverityDescription ?? 'Good Service'),
    reason:
      typeof status?.reason === 'string' && status.reason.trim().length > 0
        ? status.reason
        : undefined,
  }));

  let worst = normalised[0];
  for (const candidate of normalised.slice(1)) {
    const worstRank = getSeverityRank(worst.statusSeverity, worst.statusSeverityDescription);
    const candidateRank = getSeverityRank(candidate.statusSeverity, candidate.statusSeverityDescription);
    if (candidateRank > worstRank) {
      worst = candidate;
    } else if (candidateRank === worstRank && !worst.reason && candidate.reason) {
      worst = candidate;
    }
  }

  return worst;
}
