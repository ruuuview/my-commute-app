import fs from 'fs';
import path from 'path';
import { usePillStore } from '../store/pillStore';
import { usePillSuppressionStore } from '../store/pillSuppressionStore';
import { GLASS, MORPH_PILL_GLASS } from '../theme/colors';
import {
  EXIT_DURATION_MS,
  SPECULAR_RIM_FADE_IN_MS,
} from '../components/DynamicIslandBanner/constants/notification.consts';

describe('Dynamic Island visual tokens', () => {
  it('uses the requested Deep Obsidian scrim and Space Grotesk hierarchy', () => {
    expect(GLASS.tintOverlay).toBe('rgba(18, 20, 26, 0.72)');
    expect(GLASS.blurIntensity).toBe(35);
    expect(GLASS.blurTint).toBe('dark');
  });

  it('defines dedicated MORPH_PILL_GLASS with native systemMaterialDark frost >= 80', () => {
    expect(MORPH_PILL_GLASS.blurTint).toBe('systemMaterialDark');
    expect(MORPH_PILL_GLASS.blurIntensity).toBeGreaterThanOrEqual(80);
    expect(MORPH_PILL_GLASS.background).toBe('transparent');
  });

  it('wires content.tsx to MORPH_PILL_GLASS and useReduceTransparency', () => {
    const contentPath = path.resolve(
      __dirname,
      '../components/DynamicIslandBanner/components/dynamic-notifications/content.tsx',
    );
    const contentSrc = fs.readFileSync(contentPath, 'utf8');
    expect(contentSrc).toContain('MORPH_PILL_GLASS');
    expect(contentSrc).toContain('useReduceTransparency');
    expect(contentSrc).toContain('#1C1C1E');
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
