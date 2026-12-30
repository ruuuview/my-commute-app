import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { render, waitFor } from '@testing-library/react-native';

const mockFetchOnce = jest.fn();
const mockGetCachedArrivals = jest.fn();
const mockGetCachedArrivalEntry = jest.fn();
const mockFetchFirstTrain = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

jest.mock('expo-blur', () => ({
  BlurView: () => null,
}));

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light' },
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('phosphor-react-native', () => ({
  CaretLeft: () => null,
  Train: () => null,
}));

jest.mock('../components/DashboardGradient', () => ({
  DashboardGradient: () => null,
}));

jest.mock('../hooks/useReduceTransparency', () => ({
  useReduceTransparency: () => false,
}));

jest.mock('../store/userPreferencesStore', () => ({
  useUserPreferencesStore: (selector: (s: any) => any) =>
    selector({
      stationFilterToggles: {},
      toggleStationFilter: jest.fn(),
      pinnedStations: [
        { id: '940GZZLUKSX', name: "King's Cross", lines: ['victoria'], zone: 1, role: 'home' },
        { id: '940GZZLUOXC', name: 'Oxford Circus', lines: ['victoria'], zone: 1, role: 'work' },
      ],
    }),
}));

jest.mock('../store/lineDataStore', () => ({
  useLineDataStore: (selector: (s: any) => any) => selector({ lines: {} }),
}));

jest.mock('../services/stationArrivalsStore', () => ({
  fetchOnce: (...args: any[]) => mockFetchOnce(...args),
  getCachedArrivals: (...args: any[]) => mockGetCachedArrivals(...args),
  getCachedArrivalEntry: (...args: any[]) => mockGetCachedArrivalEntry(...args),
}));

jest.mock('../services/apiService', () => ({
  fetchFirstTrain: (...args: any[]) => mockFetchFirstTrain(...args),
}));

import StationDetailScreen from '../components/StationDetailScreen';

describe('StationDetailScreen real TfL first-train (Option 2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetCachedArrivals.mockReturnValue([]);
    mockGetCachedArrivalEntry.mockReturnValue(undefined);
    mockFetchOnce.mockResolvedValue([]);
  });

  test('removes fabricated hash-based schedule times from StationDetailScreen', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../components/StationDetailScreen.tsx'),
      'utf8',
    );
    expect(src).not.toContain('getDailyLineSchedule');
    expect(src).not.toMatch(/18\s*\+\s*\(seed\s*%\s*18\)/);
    expect(src).not.toMatch(/20\s*\+\s*\(seed\s*%\s*24\)/);
  });

  test('shows real TfL first train time in empty state when arrivals are empty', async () => {
    mockFetchFirstTrain.mockResolvedValue({
      stationId: '940GZZLUKSX',
      destinationId: '940GZZLUOXC',
      lineId: 'victoria',
      firstTrain: '05:31',
      departureDateTime: '2026-12-30T05:31:00',
      date: '20261230',
      source: 'tfl_journey_planner',
    });

    const { getByTestId } = await render(
      <StationDetailScreen
        stationId="940GZZLUKSX"
        stationName="King's Cross"
        selectedLines={['victoria']}
      />,
    );

    await waitFor(() => {
      expect(getByTestId('screen-first-train')).toBeTruthy();
    });
    expect(mockFetchFirstTrain).toHaveBeenCalledWith('940GZZLUKSX', '940GZZLUOXC', 'victoria');
    expect(getByTestId('screen-first-train').props.children).toContain('05:31');
    expect(getByTestId('screen-first-train').props.children).toContain('Oxford Circus');
  });

  test('omits first train row when TfL returns null (fail-closed)', async () => {
    mockFetchFirstTrain.mockResolvedValue(null);

    const { getByTestId, queryByTestId } = await render(
      <StationDetailScreen
        stationId="940GZZLUKSX"
        stationName="King's Cross"
        selectedLines={['victoria']}
      />,
    );

    await waitFor(() => {
      expect(getByTestId('screen-empty')).toBeTruthy();
    });
    expect(queryByTestId('screen-first-train')).toBeNull();
  });
});
