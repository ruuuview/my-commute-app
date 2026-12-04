import fs from 'fs';
import path from 'path';
import { usePillStore } from '../store/pillStore';
import { usePillSuppressionStore } from '../store/pillSuppressionStore';
import { GLASS } from '../theme/colors';
import {
  EXIT_DURATION_MS,
  GLASS_IN_END,
  INK_CLEAR_END,
  SPECULAR_RIM_FADE_IN_MS,
} from '../components/DynamicIslandBanner/constants/notification.consts';

describe('Dynamic Island visual tokens', () => {
  it('uses the requested Deep Obsidian scrim and Space Grotesk hierarchy', () => {
    expect(GLASS.tintOverlay).toBe('rgba(18, 20, 26, 0.72)');
    expect(GLASS.blurIntensity).toBe(35);
    expect(GLASS.blurTint).toBe('dark');
    expect(GLASS.background).toBe('transparent');
  });

  it('wires content.tsx to pure ManageStations-matched GLASS without sheen or lingering ink', () => {
    const contentPath = path.resolve(
      __dirname,
      '../components/DynamicIslandBanner/components/dynamic-notifications/content.tsx',
    );
    const contentSrc = fs.readFileSync(contentPath, 'utf8');
    expect(contentSrc).toContain('GLASS');
    expect(contentSrc).toContain('GLASS.blurIntensity');
    expect(contentSrc).toContain('GLASS.blurTint');
    expect(contentSrc).toContain('useReduceTransparency');
    expect(contentSrc).toContain('#1C1C1E');
    expect(contentSrc).not.toContain('LinearGradient');
    // Hybrid surface: native regular dark glass on iOS 26+, never a dark wash
    expect(contentSrc).toContain('GlassView');
    expect(contentSrc).toContain('glassEffectStyle="regular"');
    expect(contentSrc).toContain('colorScheme="dark"');
    expect(contentSrc).not.toContain('tintOverlay');
    expect(INK_CLEAR_END).toBeLessThanOrEqual(GLASS_IN_END);
  });

  it('keeps hardware GlassView constants and specifies independently timed rim and shell motion', () => {
    expect(EXIT_DURATION_MS).toBe(750);
    expect(SPECULAR_RIM_FADE_IN_MS).toBe(120);
  });
});

describe('Dynamic Island focused-interaction suppression', () => {
  beforeEach(() => {
    usePillStore.getState().clearPill();
    usePillSuppressionStore.getState().resetForTests();
  });

  it.each(['onboarding', 'modal', 'card-drag'] as const)(
    'rejects a pill while %s owns the UI',
    (reason) => {
      usePillSuppressionStore.getState().beginSuppression(reason);
      usePillStore.getState().requestPill({
        kind: 'intent', id: `blocked-${reason}`, title: 'Title', message: 'Message', accent: '#fff',
      });
      expect(usePillStore.getState().active).toBeNull();
    },
  );

  it('does not resume until every overlapping modal is closed', () => {
    const suppressions = usePillSuppressionStore.getState();
    suppressions.beginSuppression('modal');
    suppressions.beginSuppression('modal');
    suppressions.endSuppression('modal');
    expect(usePillSuppressionStore.getState().isSuppressed).toBe(true);
    usePillSuppressionStore.getState().endSuppression('modal');
    expect(usePillSuppressionStore.getState().isSuppressed).toBe(false);
  });
});
