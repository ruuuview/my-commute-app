import React from 'react';
import { render, waitFor } from '@testing-library/react-native';
import fs from 'fs';
import path from 'path';
import { createMMKV } from 'react-native-mmkv';
import { ManageLinesModal } from '../components/ManageLinesModal';
import { StationCard } from '../components/StationCard';
import StationDetailScreen from '../components/StationDetailScreen';
import { prefetchLineStatuses } from '../services/prefetchService';
import { useLineDataStore } from '../store/lineDataStore';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import {
  fetchOnce,
  setCachedArrivals,
  clearMemoryArrivalsForTesting,
  resetArrivalsStoreForTesting,
} from '../services/stationArrivalsStore';
import * as apiService from '../services/apiService';
import {
  syncWatchedLinesToProfile,
  WATCHED_LINES_QUEUE_ID,
  WATCHED_LINES_QUEUE_KEY,
} from '../services/notificationRegistrationService';
import { ensureDeviceIdentity } from '../services/deviceIdentity';

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('../services/apiService', () => {
  const actual = jest.requireActual('../services/apiService');
  return {
    ...actual,
    fetchNormalizedStationArrivals: jest.fn(),
  };
});

jest.mock('../services/deviceIdentity', () => ({
  ensureDeviceIdentity: jest.fn().mockResolvedValue({
    userId: 'mock-user-1',
    apiKey: 'mock-key-1',
  }),
}));

describe('Wasted App Loads Elimination Invariants (Batch 2)', () => {
  const originalFetch = global.fetch;
  const rootDir = path.resolve(__dirname, '..');

  beforeEach(() => {
    jest.clearAllMocks();
    resetArrivalsStoreForTesting();
    useLineDataStore.getState().clearStore();
    useUserPreferencesStore.setState({
      selectedLines: ['victoria'],
      lastKnownData: [],
      stationFilterToggles: {},
    } as any);
    try {
      (createMMKV({ id: WATCHED_LINES_QUEUE_ID }) as any).clearAll?.();
      (createMMKV({ id: WATCHED_LINES_QUEUE_ID }) as any).delete?.(WATCHED_LINES_QUEUE_KEY);
    } catch {
      // ignore
    }
    (ensureDeviceIdentity as jest.Mock).mockResolvedValue({
      userId: 'mock-user-1',
      apiKey: 'mock-key-1',
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  // ── 1. ManageLinesModal seeds from useLineDataStore / lastKnownData ─
  test('1A. ManageLinesModal seeds statuses from useLineDataStore without flashing Loading status...', async () => {
    useLineDataStore.getState().setLines([
      {
        id: 'victoria',
        name: 'Victoria',
        color: '#0098D4',
        status: 'Minor Delays',
        status_severity: 9,
      },
      {
        id: 'liberty',
        name: 'Liberty',
        color: '#5D6061',
        status: 'Severe Delays',
        status_severity: 6,
      },
    ]);

    global.fetch = jest.fn(() => new Promise(() => {})) as any;

    const { queryByText } = await render(
      <ManageLinesModal visible={true} onClose={jest.fn()} />
    );

    expect(queryByText('Loading status...')).toBeNull();
    expect(queryByText('Minor delays')).toBeTruthy();
    expect(queryByText('Severe delays')).toBeTruthy();
  });

  test('1B. ManageLinesModal seeds statuses from lastKnownData when lineDataStore is empty', async () => {
    useUserPreferencesStore.setState({
      lastKnownData: [
        {
          id: 'central',
          name: 'Central',
          color: '#E32017',
          status: 'Part Suspended',
          status_severity: 5,
        },
      ],
    } as any);

    global.fetch = jest.fn(() => new Promise(() => {})) as any;

    const { queryByText } = await render(
      <ManageLinesModal visible={true} onClose={jest.fn()} />
    );

    expect(queryByText('Loading status...')).toBeNull();
    expect(queryByText('Suspended')).toBeTruthy();
  });

  // ── 2. prefetchService aggregates 6 Overground branches into 'overground' ─
  test('2. prefetchLineStatuses aggregates Overground branches into virtual overground entry', async () => {
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url.includes('api.tfl.gov.uk')) {
        return Promise.resolve({
          ok: true,
          json: async () => [
            { id: 'victoria', name: 'Victoria', lineStatuses: [{ statusSeverity: 10, statusSeverityDescription: 'Good Service' }] },
            { id: 'liberty', name: 'Liberty', lineStatuses: [{ statusSeverity: 10, statusSeverityDescription: 'Good Service' }] },
            { id: 'lioness', name: 'Lioness', lineStatuses: [{ statusSeverity: 9, statusSeverityDescription: 'Minor Delays' }] },
            { id: 'mildmay', name: 'Mildmay', lineStatuses: [{ statusSeverity: 10, statusSeverityDescription: 'Good Service' }] },
            { id: 'suffragette', name: 'Suffragette', lineStatuses: [{ statusSeverity: 10, statusSeverityDescription: 'Good Service' }] },
            { id: 'weaver', name: 'Weaver', lineStatuses: [{ statusSeverity: 6, statusSeverityDescription: 'Severe Delays', reason: 'Signal failure' }] },
            { id: 'windrush', name: 'Windrush', lineStatuses: [{ statusSeverity: 10, statusSeverityDescription: 'Good Service' }] },
          ],
        });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    }) as any;

    await prefetchLineStatuses();

    const lines = useLineDataStore.getState().lines;
    expect(lines['overground']).toBeDefined();
    expect(lines['overground'].status_severity).toBe(6);
    expect(lines['overground'].status).toBe('Severe Delays');
    expect(lines['overground'].reason).toBe('Signal failure');
  });

  // ── 3. StationCard & StationDetailScreen route through fetchOnce ───
  test('3A. StationCard & StationDetailScreen route fetches through fetchOnce (not raw fetchNormalizedStationArrivals)', () => {
    const cardSrc = fs.readFileSync(path.join(rootDir, 'components', 'StationCard.tsx'), 'utf8');
    const detailSrc = fs.readFileSync(path.join(rootDir, 'components', 'StationDetailScreen.tsx'), 'utf8');

    expect(cardSrc).toContain('fetchOnce');
    expect(cardSrc).not.toContain('fetchNormalizedStationArrivals');

    expect(detailSrc).toContain('fetchOnce');
    expect(detailSrc).not.toContain('fetchNormalizedStationArrivals');
  });

  test('3B. StationCard reuses fresh stationArrivalsStore cache with 0 network calls', async () => {
    setCachedArrivals('940GZZLUVIC', [
      {
        lineId: 'victoria',
        lineName: 'Victoria',
        lineColor: '#0098D4',
        minutesAway: 3,
        destination: 'Brixton',
        platform: 'P1',
        expectedArrival: '2026-11-27T12:03:00Z',
        line: 'Victoria',
        minutes_away: 3,
        expected_arrival: '2026-11-27T12:03:00Z',
      },
    ]);

    const { getByText } = await render(
      <StationCard
        station={{ id: '940GZZLUVIC', name: 'Victoria', lines: ['victoria'] }}
        showLedger={true}
        mode="dashboard"
      />
    );

    await waitFor(() => {
      expect(getByText('Brixton')).toBeTruthy();
    });
    expect(apiService.fetchNormalizedStationArrivals).not.toHaveBeenCalled();
  });

  test('3C. StationDetailScreen reuses fresh stationArrivalsStore cache on mount with 0 network calls', async () => {
    setCachedArrivals('940GZZLUVIC', [
      {
        lineId: 'victoria',
        lineName: 'Victoria',
        lineColor: '#0098D4',
        minutesAway: 4,
        destination: 'Walthamstow Central',
        platform: 'P2',
        expectedArrival: '2026-11-27T12:04:00Z',
        line: 'Victoria',
        minutes_away: 4,
        expected_arrival: '2026-11-27T12:04:00Z',
      },
    ]);

    const { getByText } = await render(
      <StationDetailScreen
        stationId="940GZZLUVIC"
        stationName="Victoria"
        selectedLines={['victoria']}
      />
    );

    await waitFor(() => {
      expect(getByText('Walthamstow Central')).toBeTruthy();
    });
    expect(apiService.fetchNormalizedStationArrivals).not.toHaveBeenCalled();
  });

  test('3D. StationCard filters cached arrivals by selectedLines on initial render and does not flash Loading arrivals on cached empty state', async () => {
    setCachedArrivals('940GZZLUVIC', [
      {
        lineId: 'victoria',
        lineName: 'Victoria',
        lineColor: '#0098D4',
        minutesAway: 3,
        destination: 'Brixton',
        platform: 'P1',
        expectedArrival: '2026-11-27T12:03:00Z',
        line: 'Victoria',
        minutes_away: 3,
        expected_arrival: '2026-11-27T12:03:00Z',
      },
      {
        lineId: 'circle',
        lineName: 'Circle',
        lineColor: '#FFD300',
        minutesAway: 2,
        destination: 'Edgware Road',
        platform: 'P3',
        expectedArrival: '2026-11-27T12:02:00Z',
        line: 'Circle',
        minutes_away: 2,
        expected_arrival: '2026-11-27T12:02:00Z',
      },
    ]);

    const { queryByText, unmount } = await render(
      <StationCard
        station={{ id: '940GZZLUVIC', name: 'Victoria', lines: ['victoria', 'circle'] }}
        showLedger={true}
        mode="dashboard"
      />
    );

    // Immediately on first render (before effect), unselected 'Edgware Road' must NOT flash
    expect(queryByText('Brixton')).toBeTruthy();
    expect(queryByText('Edgware Road')).toBeNull();
    unmount();

    // Cached empty state (legitimate night 0 trains) must NOT flash 'Loading arrivals...'
    setCachedArrivals('940GZZLUVIC', []);
    const { queryByText: queryEmpty } = await render(
      <StationCard
        station={{ id: '940GZZLUVIC', name: 'Victoria', lines: ['victoria'] }}
        showLedger={true}
        mode="dashboard"
      />
    );
    expect(queryEmpty('Loading arrivals...')).toBeNull();
  });

  test('3E. fetchOnce hydrates fresh MMKV cache on cold memory boot with 0 network calls', async () => {
    setCachedArrivals('940GZZLUOXC', [
      {
        lineId: 'victoria',
        lineName: 'Victoria',
        lineColor: '#0098D4',
        minutesAway: 2,
        destination: 'Brixton',
        platform: 'P1',
        expectedArrival: '2026-11-27T12:02:00Z',
        line: 'Victoria',
        minutes_away: 2,
        expected_arrival: '2026-11-27T12:02:00Z',
      },
    ]);

    // Simulate cold app boot: clear in-memory Map while keeping MMKV intact
    clearMemoryArrivalsForTesting();

    const result = await fetchOnce('940GZZLUOXC');
    expect(result).toHaveLength(1);
    expect(result[0].destination).toBe('Brixton');
    expect(apiService.fetchNormalizedStationArrivals).not.toHaveBeenCalled();
  });

  // ── 4. syncWatchedLinesToProfile skips duplicate boot uploads ───────
  test('4. syncWatchedLinesToProfile skips redundant POST when normalized lines unchanged, unless queued or forced', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    }) as any;

    // First sync -> fires POST
    const r1 = await syncWatchedLinesToProfile(['victoria', 'central']);
    expect(r1).toEqual({ synced: true, queued: false });
    expect(global.fetch).toHaveBeenCalledTimes(1);

    // Duplicate boot sync with same lines (different order) -> 0 POSTs
    const r2 = await syncWatchedLinesToProfile(['central', 'victoria']);
    expect(r2).toEqual({ synced: true, queued: false });
    expect(global.fetch).toHaveBeenCalledTimes(1);

    // Changed lines -> fires POST
    const r3 = await syncWatchedLinesToProfile(['central', 'victoria', 'jubilee']);
    expect(r3).toEqual({ synced: true, queued: false });
    expect(global.fetch).toHaveBeenCalledTimes(2);

    // Forced sync (e.g. explicit modal close) -> bypasses guard and fires POST
    const r4 = await (syncWatchedLinesToProfile as any)(['central', 'victoria', 'jubilee'], { force: true });
    expect(r4).toEqual({ synced: true, queued: false });
    expect(global.fetch).toHaveBeenCalledTimes(3);

    // Pending offline queue -> bypasses guard and fires POST
    const mmkv = createMMKV({ id: WATCHED_LINES_QUEUE_ID }) as any;
    mmkv.set(WATCHED_LINES_QUEUE_KEY, JSON.stringify(['central', 'victoria', 'jubilee']));
    const r5 = await syncWatchedLinesToProfile(['central', 'victoria', 'jubilee']);
    expect(r5).toEqual({ synced: true, queued: false });
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });
});
