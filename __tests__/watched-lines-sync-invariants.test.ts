// frontend/__tests__/watched-lines-sync-invariants.test.ts
// Invariant contract for watched lines backend synchronization:
//
// 1. syncWatchedLinesToProfile sends POST /api/profile with { watchedLines: string[] }
//    and device identity headers (x-user-id, x-api-key).
// 2. Strict permission immunity: syncWatchedLinesToProfile succeeds even when
//    Notifications.getPermissionsAsync throws, proving zero permission coupling.
// 3. Network failure or identity unreadiness queues lines into MMKV (pending_watched_lines_sync).
// 4. flushPendingWatchedLinesSync makes ZERO network calls when queue is empty;
//    delivers queued lines and clears queue when populated.
// 5. Cold boot recovery: queued lines drain immediately upon ensureDeviceIdentity
//    resolution without needing an AppState foreground transition.
// 6. Source-code wiring invariants: ManageLinesModal (onClose), stations.tsx (finishOnboarding),
//    and _layout.tsx (_hasHydrated) all invoke syncWatchedLinesToProfile.

import * as Notifications from 'expo-notifications';
import { createMMKV } from 'react-native-mmkv';
import * as fs from 'fs';
import * as path from 'path';
import {
  syncWatchedLinesToProfile,
  flushPendingWatchedLinesSync,
  WATCHED_LINES_QUEUE_ID,
  WATCHED_LINES_QUEUE_KEY,
} from '../services/notificationRegistrationService';
import { ensureDeviceIdentity } from '../services/deviceIdentity';
import { APP_CONFIG } from '../config/app.config';

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(),
  getDevicePushTokenAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn().mockResolvedValue('notif-123'),
  dismissNotificationAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../services/deviceIdentity', () => ({
  ensureDeviceIdentity: jest.fn().mockResolvedValue({
    userId: 'mock-device-user-789',
    apiKey: 'mock-device-key-abc',
  }),
}));

const mockedIdentity = ensureDeviceIdentity as jest.Mock;

function getQueueMMKV() {
  return createMMKV({ id: WATCHED_LINES_QUEUE_ID }) as any as {
    getString: (k: string) => string | undefined;
    set: (k: string, v: string) => void;
    contains: (k: string) => boolean;
    delete: (k: string) => void;
  };
}

describe('Watched Lines Synchronization Invariants (TDD)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedIdentity.mockResolvedValue({
      userId: 'mock-device-user-789',
      apiKey: 'mock-device-key-abc',
    });
    try {
      getQueueMMKV().delete(WATCHED_LINES_QUEUE_KEY);
    } catch {
      // MMKV mock handles delete
    }
  });

  afterEach(() => {
    global.fetch = originalFetch;
    try {
      getQueueMMKV().delete(WATCHED_LINES_QUEUE_KEY);
    } catch {
      // cleanup
    }
  });

  test('Invariant 1: syncWatchedLinesToProfile sends POST /api/profile with device identity headers', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
      text: async () => '',
    } as any);

    const testLines = ['central', 'victoria'];
    const result = await syncWatchedLinesToProfile(testLines);

    expect(result).toEqual({ synced: true, queued: false });
    expect(global.fetch).toHaveBeenCalledWith(
      `${APP_CONFIG.BACKEND_URL}/api/profile`,
      expect.objectContaining({
        method: 'POST',
      })
    );

    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe(`${APP_CONFIG.BACKEND_URL}/api/profile`);
    const headers = init.headers as Record<string, string>;
    expect(headers['x-user-id']).toBe('mock-device-user-789');
    expect(headers['x-api-key']).toBe('mock-device-key-abc');
    expect(headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(init.body);
    expect(body.watchedLines).toEqual(['central', 'victoria']);
    expect(getQueueMMKV().getString(WATCHED_LINES_QUEUE_KEY)).toBeFalsy();
  });

  test('Invariant 2: Permission immunity — succeeds even if Notifications APIs throw', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockImplementation(() => {
      throw new Error('FATAL: Notification permissions API must never be accessed during line sync');
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    } as any);

    const result = await syncWatchedLinesToProfile(['elizabeth']);
    expect(result).toEqual({ synced: true, queued: false });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('Invariant 3: Network failure queues latest lines in MMKV and reports queued: true', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('Network connection offline'));

    const lines = ['jubilee', 'northern'];
    const result = await syncWatchedLinesToProfile(lines);

    expect(result).toEqual({ synced: false, queued: true });
    const queuedRaw = getQueueMMKV().getString(WATCHED_LINES_QUEUE_KEY);
    expect(queuedRaw).toBeTruthy();
    expect(JSON.parse(queuedRaw!)).toEqual(['jubilee', 'northern']);
  });

  test('Invariant 4: Empty queue bypass — flushPendingWatchedLinesSync makes 0 network calls when queue is empty', async () => {
    global.fetch = jest.fn();

    await flushPendingWatchedLinesSync();

    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('Invariant 5: flushPendingWatchedLinesSync drains queue and clears MMKV', async () => {
    getQueueMMKV().set(WATCHED_LINES_QUEUE_KEY, JSON.stringify(['piccadilly']));

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    } as any);

    await flushPendingWatchedLinesSync();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(init.body).watchedLines).toEqual(['piccadilly']);
    expect(getQueueMMKV().getString(WATCHED_LINES_QUEUE_KEY)).toBeFalsy();
  });

  test('Invariant 6: Cold boot identity recovery — flushes queued lines when identity resolves', async () => {
    // 1. Initial call when identity is unready (returns null)
    mockedIdentity.mockResolvedValueOnce({ userId: undefined, apiKey: undefined });
    global.fetch = jest.fn();

    const result = await syncWatchedLinesToProfile(['bakerloo']);
    expect(result).toEqual({ synced: false, queued: true });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(getQueueMMKV().getString(WATCHED_LINES_QUEUE_KEY)).toBeTruthy();

    // 2. Identity resolves later — flushPendingWatchedLinesSync flushes successfully without AppState cycle
    mockedIdentity.mockResolvedValue({
      userId: 'mock-device-user-789',
      apiKey: 'mock-device-key-abc',
    });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    } as any);

    await flushPendingWatchedLinesSync();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(init.body).watchedLines).toEqual(['bakerloo']);
    expect(getQueueMMKV().getString(WATCHED_LINES_QUEUE_KEY)).toBeFalsy();
  });

  test('Invariant 7: Source wiring — ManageLinesModal, stations.tsx, and _layout.tsx invoke syncWatchedLinesToProfile', () => {
    const manageModalPath = path.resolve(__dirname, '../components/ManageLinesModal.tsx');
    const manageModalSrc = fs.readFileSync(manageModalPath, 'utf8');
    expect(manageModalSrc).toContain('syncWatchedLinesToProfile');

    const stationsPath = path.resolve(__dirname, '../app/onboarding/stations.tsx');
    const stationsSrc = fs.readFileSync(stationsPath, 'utf8');
    expect(stationsSrc).toContain('syncWatchedLinesToProfile');

    const layoutPath = path.resolve(__dirname, '../app/_layout.tsx');
    const layoutSrc = fs.readFileSync(layoutPath, 'utf8');
    expect(layoutSrc).toContain('syncWatchedLinesToProfile');
    expect(layoutSrc).toContain('flushPendingWatchedLinesSync');
  });
});
