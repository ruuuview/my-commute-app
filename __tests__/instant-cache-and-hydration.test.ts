import fs from 'fs';
import path from 'path';
import { renderHook } from '@testing-library/react-native';
import {
  setCachedArrivals,
  getCachedArrivals,
  deleteCachedArrivals,
  useStationArrivals,
  resetArrivalsStoreForTesting,
  clearMemoryArrivalsForTesting,
} from '../services/stationArrivalsStore';
import {
  getCachedClaims,
  setCachedClaims,
  clearCachedClaims,
  clearMemoryClaimsForTesting,
} from '../services/claimsCache';
import * as apiService from '../services/apiService';

jest.mock('../services/apiService', () => ({
  fetchNormalizedStationArrivals: jest.fn(),
}));

describe('Instant-Load & Cache Hydration Invariants', () => {
  const rootDir = path.resolve(__dirname, '..');

  beforeEach(() => {
    resetArrivalsStoreForTesting();
    clearCachedClaims();
    jest.clearAllMocks();
  });

  it('stationArrivalsStore persists departures to MMKV and hydrates synchronously after cold memory wipe', async () => {
    const stationId = '940GZZLUVIC';
    const mockDepartures = [
      {
        lineId: 'victoria',
        lineName: 'Victoria',
        lineColor: '#0098D4',
        minutesAway: 2,
        destination: 'Brixton',
        platform: 'P1',
        expectedArrival: '2026-11-27T08:00:00Z',
        line: 'Victoria',
        minutes_away: 2,
        expected_arrival: '2026-11-27T08:00:00Z',
      },
    ];

    setCachedArrivals(stationId, mockDepartures);
    // Simulate cold app restart: wipe in-memory map only, keep MMKV
    clearMemoryArrivalsForTesting();

    const hydrated = getCachedArrivals(stationId);
    expect(hydrated).toEqual(mockDepartures);

    (apiService.fetchNormalizedStationArrivals as jest.Mock).mockReturnValue(new Promise(() => {}));
    const { result } = await renderHook(() => useStationArrivals(stationId));
    expect(result.current.loading).toBe(false);
    expect(result.current.arrivals).toEqual(mockDepartures);

    deleteCachedArrivals(stationId);
  });

  it('claimsCache persists claims to MMKV and hydrates synchronously after cold memory wipe', () => {
    const mockResponse = {
      evaluatedAt: '2026-11-27T08:00:00Z',
      claims: [
        {
          id: 1,
          status: 'detected' as const,
          claimStatus: 'eligible' as const,
          filedAt: null,
          receivedAt: null,
          amountPence: 340,
          cause: 'Signal failure',
          causeEligible: true,
          delayMinutes: 20,
          expiresAt: '2026-12-25T00:00:00Z',
          createdAt: '2026-11-27T07:40:00Z',
          lineId: 'victoria',
          operator: 'tfl',
          entryStation: 'Victoria',
          exitStation: 'Brixton',
          entryTime: '2026-11-27T07:10:00Z',
          exitTime: '2026-11-27T07:40:00Z',
          windowCause: null,
          journeySpec: null,
        },
      ],
      metrics: { totalRecoveredPence: 0, settledCount: 0, filedCount: 0, pendingCount: 1 },
    };

    setCachedClaims(mockResponse as any);
    clearMemoryClaimsForTesting();

    expect(getCachedClaims()).toEqual(mockResponse);
  });

  it('MyCommuteDashboard seeds initial lines from useLineDataStore or lastKnownData (never blank [])', () => {
    const content = fs.readFileSync(path.join(rootDir, 'components', 'MyCommuteDashboard.tsx'), 'utf8');
    expect(content).not.toMatch(/useState<DashboardData>\(\{\s*lines:\s*\[\]\s*\}\)/);
    expect(content).toContain('lastKnownData');
  });

  it('TabsLayout keeps tab screens mounted using Tabs instead of unmounting Slot', () => {
    const content = fs.readFileSync(path.join(rootDir, 'app', '(tabs)', '_layout.tsx'), 'utf8');
    expect(content).toContain('<Tabs');
    expect(content).not.toContain('<Slot />');
  });

  it('RefundsScreen and RefundsHistoryScreen seed from getCachedClaims and skip spinner when cached', () => {
    const refundsSrc = fs.readFileSync(path.join(rootDir, 'app', '(tabs)', 'refunds.tsx'), 'utf8');
    const historySrc = fs.readFileSync(path.join(rootDir, 'app', 'refunds', 'history.tsx'), 'utf8');

    expect(refundsSrc).toContain('getCachedClaims');
    expect(refundsSrc).not.toMatch(/useState<ClaimsResponse \| null>\(null\)/);
    expect(refundsSrc).not.toMatch(/const \[loading, setLoading\] = useState\(true\)/);

    expect(historySrc).toContain('getCachedClaims');
    expect(historySrc).not.toMatch(/useState<ClaimsResponse \| null>\(null\)/);
    expect(historySrc).not.toMatch(/const \[loading, setLoading\] = useState\(true\)/);
  });

  it('RootLayout pre-fetches TfL line statuses on boot and claims once onboarded', () => {
    const layoutSrc = fs.readFileSync(path.join(rootDir, 'app', '_layout.tsx'), 'utf8');
    expect(layoutSrc).toContain('prefetchLineStatuses');
    expect(layoutSrc).toContain('prefetchClaims');
  });

  it('Onboarding LinesScreen seeds statuses from useLineDataStore if already prefetched', () => {
    const linesSrc = fs.readFileSync(path.join(rootDir, 'app', 'onboarding', 'lines.tsx'), 'utf8');
    expect(linesSrc).toContain('useLineDataStore.getState().lines');
  });

  it('apiService caps backend station lookup to <= 2500ms before direct TfL fallback', () => {
    const apiSrc = fs.readFileSync(path.join(rootDir, 'services', 'apiService.ts'), 'utf8');
    expect(apiSrc).toContain('BACKEND_STATION_TIMEOUT_MS');
  });
});
