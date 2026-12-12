// frontend/__tests__/widget-real-sync-invariants.test.ts
// ==============================================================================
// Wave 1.2 — Widget real-sync invariants (runtime behavioral verification).
//
// Verifies runtime execution across all widget-sync seams:
//   1. pickWorstStatus resolves by canonical rank, never array order.
//   2. LiveActivityService.syncWidgetCache never fabricates 'Good Service' when
//      no live statuses are supplied, and never stamps its debounce before a
//      successful native write.
//   3. BACKGROUND_FETCH_TASK in backgroundTask.ts aggregates Overground
//      branches (preserving status_severity and all-Good fallback), normalises
//      line IDs (including 'Hammersmith & City'), and bridges through
//      LiveActivityService.syncWidgetCache rather than direct native calls.
//   4. prefetchLineStatuses picks the worst status per line, not [0], and
//      aggregates Overground branches.
//   5. Dashboard buildWidgetCustomStatuses normalises selected line IDs to
//      strings and never invents a 'Good service' snapshot for unresolved lines.
//   6. fetchOnboardingLineStatuses prefers the backend aggregate and falls
//      back to direct TfL with pickWorstStatus when backend fails.
//   7. Swift CommuteWidget.swift, backend/lib/severity.ts, and frontend
//      getSeverityRank agree on all canonical severity codes (0..20).
// ==============================================================================

import fs from 'fs';
import path from 'path';
import { Platform } from 'react-native';
import { pickWorstStatus } from '../utils/worstLineStatus';
import { getSeverityRank } from '../utils/getSeverityColor';
import { LiveActivityService } from '../services/LiveActivityService';
import { prefetchLineStatuses } from '../services/prefetchService';
import { useLineDataStore } from '../store/lineDataStore';
import { useUserPreferencesStore } from '../store/userPreferencesStore';
import { buildWidgetCustomStatuses } from '../components/MyCommuteDashboard';
import { fetchOnboardingLineStatuses } from '../app/onboarding/lines';
import * as TaskManager from 'expo-task-manager';
import '../services/backgroundTask';

jest.mock('expo-task-manager', () => {
  const tasks: Record<string, (arg?: any) => Promise<any>> = {};
  return {
    __tasks: tasks,
    defineTask: jest.fn((name: string, fn: (arg?: any) => Promise<any>) => {
      tasks[name] = fn;
    }),
    isTaskDefined: jest.fn((name: string) => Boolean(tasks[name])),
    isTaskRegisteredAsync: jest.fn().mockResolvedValue(false),
  };
});

jest.mock('expo-background-fetch', () => ({
  BackgroundFetchResult: {
    NewData: 1,
    NoData: 2,
    Failed: 3,
  },
  BackgroundFetchStatus: {
    Available: 3,
    Restricted: 1,
    Denied: 2,
  },
  getStatusAsync: jest.fn().mockResolvedValue(3),
  registerTaskAsync: jest.fn().mockResolvedValue(undefined),
  unregisterTaskAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('expo-location', () => ({
  GeofencingEventType: { Enter: 1, Exit: 2 },
  getBackgroundPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  startGeofencingAsync: jest.fn().mockResolvedValue(undefined),
  stopGeofencingAsync: jest.fn().mockResolvedValue(undefined),
  hasStartedGeofencingAsync: jest.fn().mockResolvedValue(false),
}));

jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn().mockResolvedValue({ isConnected: true }),
}));

describe('Widget real-sync invariants', () => {
  const originalPlatformOS = Platform.OS;
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    LiveActivityService._resetThrottleForTesting();
    LiveActivityService._setNativeModuleForTesting(null);
    useLineDataStore.setState({ lines: {} });
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true });
    LiveActivityService._setNativeModuleForTesting(null);
    LiveActivityService._resetThrottleForTesting();
    global.fetch = originalFetch;
  });

  test('1. pickWorstStatus resolves by canonical rank, not array order', () => {
    expect(pickWorstStatus([])).toBeNull();

    expect(
      pickWorstStatus([
        { statusSeverity: 19, statusSeverityDescription: 'Information' },
        { statusSeverity: 10, statusSeverityDescription: 'Good Service' },
      ])?.statusSeverity
    ).toBe(19);

    expect(
      pickWorstStatus([
        { statusSeverity: 8, statusSeverityDescription: 'Bus Service' },
        { statusSeverity: 6, statusSeverityDescription: 'Severe Delays' },
      ])?.statusSeverity
    ).toBe(8);

    expect(
      pickWorstStatus([
        { statusSeverity: 17, statusSeverityDescription: 'Issues Reported', reason: 'Signal failure' },
        { statusSeverity: 9, statusSeverityDescription: 'Minor Delays' },
      ])?.reason
    ).toBe('Signal failure');

    expect(
      pickWorstStatus([
        { statusSeverity: 10, statusSeverityDescription: 'Good Service' },
        { statusSeverity: 10, statusSeverityDescription: 'Good Service', reason: 'Lift works' },
      ])?.reason
    ).toBe('Lift works');
  });

  test('2. syncWidgetCache never fabricates Good Service and stamps debounce only after successful write', async () => {
    const mockNative = {
      syncWidgetCache: jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('AppGroup unavailable'))
        .mockResolvedValueOnce(undefined),
    };
    LiveActivityService._setNativeModuleForTesting(mockNative);

    // 2a. Missing customStatuses -> writes linesJson, passes '' for statusesJson (no fake Good Service)
    await LiveActivityService.syncWidgetCache(['jubilee', 'Hammersmith & City']);
    expect(mockNative.syncWidgetCache).toHaveBeenCalledTimes(1);
    const [linesJson1, statusesJson1] = mockNative.syncWidgetCache.mock.calls[0];
    expect(JSON.parse(linesJson1)).toEqual([
      { id: 'jubilee', name: 'Jubilee' },
      { id: 'hammersmith-city', name: 'Hammersmith & City' },
    ]);
    expect(statusesJson1).toBe('');

    // 2b. Lines-only debounce blocks immediate redundant lines-only call when lines did not change
    await LiveActivityService.syncWidgetCache(['jubilee', 'Hammersmith & City']);
    expect(mockNative.syncWidgetCache).toHaveBeenCalledTimes(1);

    // 2c. Lines-only debounce must NOT block an incoming status-bearing sync,
    // and rejected write MUST NOT stamp status debounce so next retry fires immediately
    await LiveActivityService.syncWidgetCache(
      ['jubilee', 'Hammersmith & City'],
      [{ id: 'jubilee', name: 'Jubilee', status: 'Minor Delays', severity: 9 }]
    );
    expect(mockNative.syncWidgetCache).toHaveBeenCalledTimes(2);

    // Immediate retry after failure succeeds because failed call did not stamp debounce
    await LiveActivityService.syncWidgetCache(
      ['jubilee', 'Hammersmith & City'],
      [{ id: 'jubilee', name: 'Jubilee', status: 'Minor Delays', severity: 9 }]
    );
    expect(mockNative.syncWidgetCache).toHaveBeenCalledTimes(3);
    const [, statusesJson3] = mockNative.syncWidgetCache.mock.calls[2];
    expect(JSON.parse(statusesJson3)).toEqual([
      { id: 'jubilee', name: 'Jubilee', status: 'Minor Delays', severity: 9 },
    ]);

    // Immediate redundant status call IS debounced after a successful status write when lines are unchanged
    await LiveActivityService.syncWidgetCache(
      ['jubilee', 'Hammersmith & City'],
      [{ id: 'jubilee', name: 'Jubilee', status: 'Severe Delays', severity: 6 }]
    );
    expect(mockNative.syncWidgetCache).toHaveBeenCalledTimes(3);
  });

  test('3. backgroundTask aggregates Overground branches (with status_severity) and bridges via LiveActivityService.syncWidgetCache', async () => {
    const syncSpy = jest.spyOn(LiveActivityService, 'syncWidgetCache');
    const mockNative = { syncWidgetCache: jest.fn().mockResolvedValue(undefined) };
    LiveActivityService._setNativeModuleForTesting(mockNative);

    useUserPreferencesStore.setState({
      selectedLines: ['Hammersmith & City', 'overground'],
      notificationsGranted: false,
      calendarGranted: false,
    });
    await Promise.resolve();
    syncSpy.mockClear();
    mockNative.syncWidgetCache.mockClear();

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        { id: 'hammersmith-city', name: 'Hammersmith & City', status: 'Good Service', status_severity: 10 },
        { id: 'liberty', name: 'Liberty', status: 'Minor Delays', status_severity: 9 },
        { id: 'windrush', name: 'Windrush', status: 'Severe Delays', status_severity: 6, reason: 'Signal failure' },
      ],
    }) as jest.Mock;

    const bgTask = (TaskManager as unknown as { __tasks: Record<string, (arg?: any) => Promise<any>> }).__tasks['background-fetch-task'];
    expect(typeof bgTask).toBe('function');
    await bgTask();

    expect(syncSpy).toHaveBeenCalledTimes(1);
    const [passedSelectedLines, passedStatuses] = syncSpy.mock.calls[0];
    expect(passedSelectedLines).toEqual(['Hammersmith & City', 'overground']);
    expect(passedStatuses).toEqual([
      { id: 'hammersmith-city', name: 'Hammersmith & City', status: 'Good Service', severity: 10 },
      { id: 'overground', name: 'London Overground', status: 'Severe Delays', severity: 6 },
    ]);

    expect(mockNative.syncWidgetCache).toHaveBeenCalledTimes(1);
    const [linesJson, statusesJson] = mockNative.syncWidgetCache.mock.calls[0];
    expect(JSON.parse(linesJson)).toEqual([
      { id: 'hammersmith-city', name: 'Hammersmith & City' },
      { id: 'overground', name: 'Overground' },
    ]);
    expect(JSON.parse(statusesJson)).toEqual([
      { id: 'hammersmith-city', name: 'Hammersmith & City', status: 'Good Service', severity: 10 },
      { id: 'overground', name: 'London Overground', status: 'Severe Delays', severity: 6 },
    ]);

    // 3b. All-Good Overground branches must still resolve (not be dropped by initial severity rank)
    LiveActivityService._resetThrottleForTesting();
    syncSpy.mockClear();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        { id: 'liberty', name: 'Liberty', status: 'Good Service', status_severity: 10 },
        { id: 'windrush', name: 'Windrush', status: 'Good Service', status_severity: 10 },
      ],
    }) as jest.Mock;
    useUserPreferencesStore.setState({ selectedLines: ['overground'], notificationsGranted: false, calendarGranted: false });
    await Promise.resolve();
    LiveActivityService._resetThrottleForTesting();
    syncSpy.mockClear();

    await bgTask();
    expect(syncSpy).toHaveBeenCalledWith(['overground'], [
      { id: 'overground', name: 'London Overground', status: 'Good Service', severity: 10 },
    ]);
    syncSpy.mockRestore();
  });

  test('4. prefetchLineStatuses picks worst status per line, not lineStatuses[0]', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/api/lines')) {
        return { ok: true, json: async () => [] };
      }
      return {
        ok: true,
        json: async () => [
          {
            id: 'central',
            name: 'Central',
            lineStatuses: [
              { statusSeverity: 10, statusSeverityDescription: 'Good Service' },
              { statusSeverity: 6, statusSeverityDescription: 'Severe Delays', reason: 'Points failure' },
            ],
          },
          {
            id: 'windrush',
            name: 'Windrush',
            lineStatuses: [{ statusSeverity: 9, statusSeverityDescription: 'Minor Delays' }],
          },
        ],
      };
    }) as jest.Mock;

    await prefetchLineStatuses();

    const lines = useLineDataStore.getState().lines;
    expect(lines.central?.status).toBe('Severe Delays');
    expect(lines.central?.status_severity).toBe(6);
    expect(lines.central?.reason).toBe('Points failure');
    expect(lines.overground?.status).toBe('Minor Delays');
    expect(lines.overground?.status_severity).toBe(9);
  });

  test('5. dashboard buildWidgetCustomStatuses normalises selected line ids and never invents Good service', () => {
    const customStatuses = buildWidgetCustomStatuses(
      ['Hammersmith & City', 'Waterloo & City', 'unknown-line'],
      [
        { id: 'hammersmith-city', name: 'Hammersmith & City', status: 'Minor Delays', status_severity: 9 },
        { id: 'waterloo-city', name: 'Waterloo & City', status: '' },
      ]
    );

    expect(customStatuses).toEqual([
      { id: 'hammersmith-city', name: 'Hammersmith & City', status: 'Minor Delays', severity: 9 },
    ]);
  });

  test('6. fetchOnboardingLineStatuses prefers backend aggregate and falls back to TfL pickWorstStatus', async () => {
    // 6a. Backend aggregate succeeds
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => [
        { id: 'piccadilly', name: 'Piccadilly', status: 'Severe Delays', status_severity: 6 },
      ],
    }) as jest.Mock;

    const backendResult = await fetchOnboardingLineStatuses('https://example.test');
    expect(backendResult?.mapped.piccadilly).toEqual({ severity: 6, description: 'Severe Delays' });
    expect((global.fetch as jest.Mock).mock.calls[0][1]).toEqual({ cache: 'no-store' });

    // 6b. Backend fails -> falls back to TfL Status and picks worst status (never lineStatuses[0])
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/api/lines')) {
        return { ok: false, status: 503 };
      }
      return {
        ok: true,
        json: async () => [
          {
            id: 'victoria',
            name: 'Victoria',
            lineStatuses: [
              { statusSeverity: 10, statusSeverityDescription: 'Good Service' },
              { statusSeverity: 5, statusSeverityDescription: 'Part Closure' },
            ],
          },
        ],
      };
    }) as jest.Mock;

    const tflResult = await fetchOnboardingLineStatuses('https://example.test');
    expect(tflResult?.mapped.victoria).toEqual({ severity: 5, description: 'Part Closure' });
  });

  test('7. Swift widget, backend severity.ts, and frontend getSeverityRank match canonical contract across 0..20', () => {
    const frontendDir = path.resolve(__dirname, '..');
    const swiftCode = fs.readFileSync(path.join(frontendDir, 'targets/MyCommuteWidget/CommuteWidget.swift'), 'utf8');
    const backendCode = fs.readFileSync(path.resolve(frontendDir, '../backend/lib/severity.ts'), 'utf8');

    const swiftRanks: Record<number, number> = {};
    const swiftFnStart = swiftCode.indexOf('func getSeverityRank');
    const swiftFnSlice = swiftCode.slice(swiftFnStart, swiftCode.indexOf('}', swiftCode.indexOf('default:', swiftFnStart)) + 1);
    const caseRe = /case\s+([\d,\s]+):\s*return\s+(\d+)/g;
    let m: RegExpExecArray | null;
    while ((m = caseRe.exec(swiftFnSlice)) !== null) {
      const rank = Number(m[2]);
      for (const code of m[1].match(/\d+/g) || []) {
        swiftRanks[Number(code)] = rank;
      }
    }

    const backendRanks: Record<number, number> = {};
    const mapStart = backendCode.indexOf('const CANONICAL_RANK');
    const mapSlice = backendCode.slice(mapStart, backendCode.indexOf('}', mapStart) + 1);
    const entryRe = /(\d+)\s*:\s*(\d+)/g;
    while ((m = entryRe.exec(mapSlice)) !== null) {
      backendRanks[Number(m[1])] = Number(m[2]);
    }

    for (let code = 0; code <= 20; code += 1) {
      const feRank = getSeverityRank(code);
      const swiftRank = swiftRanks[code] ?? 0;
      const beRank = backendRanks[code] ?? 0;
      expect(swiftRank).toBe(feRank);
      expect(beRank).toBe(feRank);
    }
  });

  test('8. removing or changing selectedLines bypasses 30s debounce immediately and clears empty selection cleanly', async () => {
    const mockNative = { syncWidgetCache: jest.fn().mockResolvedValue(undefined) };
    LiveActivityService._setNativeModuleForTesting(mockNative);

    // Populate live statuses in store so syncToWidget can carry real statuses too
    useLineDataStore.getState().setLines([
      { id: 'central', name: 'Central', color: '#E32017', status: 'Minor Delays', status_severity: 9 },
      { id: 'dlr', name: 'DLR', color: '#00A4A7', status: 'Good Service', status_severity: 10 },
      { id: 'elizabeth', name: 'Elizabeth line', color: '#6950A1', status: 'Good Service', status_severity: 10 },
    ]);

    // 8a. Initial sync with 3 lines (sets debounce clocks)
    await LiveActivityService.syncWidgetCache(
      ['central', 'dlr', 'elizabeth'],
      [
        { id: 'central', name: 'Central', status: 'Minor Delays', severity: 9 },
        { id: 'dlr', name: 'DLR', status: 'Good Service', severity: 10 },
        { id: 'elizabeth', name: 'Elizabeth line', status: 'Good Service', severity: 10 },
      ]
    );
    expect(mockNative.syncWidgetCache).toHaveBeenCalledTimes(1);

    // 8b. User removes 'elizabeth' 10ms later -> MUST bypass 30s debounce immediately!
    await LiveActivityService.syncWidgetCache(['central', 'dlr']);
    expect(mockNative.syncWidgetCache).toHaveBeenCalledTimes(2);
    const [linesJsonAfterRemove] = mockNative.syncWidgetCache.mock.calls[1];
    expect(JSON.parse(linesJsonAfterRemove).map((l: any) => l.id)).toEqual(['central', 'dlr']);

    // 8c. User removes remaining lines via toggleLine -> must write '[]', never resurrect prior line
    useUserPreferencesStore.setState({ selectedLines: ['central'] });
    await Promise.resolve();
    mockNative.syncWidgetCache.mockClear();

    useUserPreferencesStore.getState().toggleLine('central');
    await Promise.resolve();
    expect(mockNative.syncWidgetCache).toHaveBeenCalled();
    const lastCall = mockNative.syncWidgetCache.mock.calls[mockNative.syncWidgetCache.mock.calls.length - 1];
    expect(JSON.parse(lastCall[0])).toEqual([]);
  });
});
