import { Platform } from 'react-native';
import { normaliseLineId } from './normaliseLineId';
import { tflCapitalise } from './tflCapitalise';

export const syncToWidget = async (selectedLines: string[]) => {
  if (Platform.OS !== 'ios') return;

  try {
    if (!selectedLines || !Array.isArray(selectedLines)) {
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { LiveActivityService } = require('../services/LiveActivityService');
    if (typeof LiveActivityService?.syncWidgetCache !== 'function') {
      return;
    }

    let customStatuses: { id: string; name: string; status: string; severity: number }[] | undefined;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { useLineDataStore } = require('../store/lineDataStore');
      const linesMap = useLineDataStore?.getState?.()?.lines || {};
      const resolved = selectedLines
        .map((rawId) => {
          const cleanId = normaliseLineId(rawId).cleanLineId;
          const obj = linesMap[cleanId] || linesMap[rawId];
          if (!obj || typeof obj.status !== 'string' || obj.status.trim().length === 0) {
            return null;
          }
          return {
            id: cleanId,
            name: obj.name || tflCapitalise(rawId),
            status: obj.status,
            severity: typeof obj.status_severity === 'number' ? obj.status_severity : 10,
          };
        })
        .filter(
          (item): item is { id: string; name: string; status: string; severity: number } =>
            item !== null
        );
      if (resolved.length > 0) {
        customStatuses = resolved;
      }
    } catch {
      // Non-fatal: lines-only sync still updates App Group myLines and triggers reloadAllTimelines
    }

    await LiveActivityService.syncWidgetCache(selectedLines, customStatuses);
  } catch (error) {
    console.error('❌ Widget Sync Failed:', error);
  }
};
