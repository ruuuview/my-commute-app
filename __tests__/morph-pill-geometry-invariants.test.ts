import { ramp } from '../components/DynamicIslandBanner/logic/ramp';
import { buildNotificationGeometry } from '../components/DynamicIslandBanner/core/build-notification-geometry';
import {
  CARD_MAX_HEIGHT,
  getNotificationLayout,
} from '../components/DynamicIslandBanner/helpers/get-notification-layout';
import {
  TIER_HEIGHT,
  tierRadius,
} from '../components/DynamicIslandBanner/components/dynamic-notifications/root';
import { PRIMER_PILL_HEIGHT } from '../store/pillStore';

jest.mock('@shopify/react-native-skia', () => ({
  Blur: () => null,
  Canvas: () => null,
  ColorMatrix: () => null,
  Fill: () => null,
  Group: () => null,
  Paint: () => null,
  RoundedRect: () => null,
  Shader: () => null,
  Shadow: () => null,
  Skia: { RuntimeEffect: { Make: jest.fn(() => null) } },
}));

describe('Morph Pill Geometry & Ramp Invariants', () => {
  describe('ramp() function', () => {
    it('monotonically clamps values between 0 and 1', () => {
      expect(ramp(0.0, 0.4, 0.6)).toBe(0);
      expect(ramp(0.39, 0.4, 0.6)).toBe(0);
      expect(ramp(0.5, 0.4, 0.6)).toBeCloseTo(0.5);
      expect(ramp(0.6, 0.4, 0.6)).toBe(1);
      expect(ramp(1.0, 0.4, 0.6)).toBe(1);
    });

    it('handles equal start and end bounds without dividing by zero', () => {
      expect(ramp(0.4, 0.5, 0.5)).toBe(0);
      expect(ramp(0.5, 0.5, 0.5)).toBe(1);
      expect(ramp(0.6, 0.5, 0.5)).toBe(1);
    });
  });

  describe('Tier Heights and Layout Invariants', () => {
    it('enforces canonical tier heights (70pt, 84pt, 96pt) from root.tsx', () => {
      expect(TIER_HEIGHT.compact).toBe(70);
      expect(TIER_HEIGHT.standard).toBe(84);
      expect(TIER_HEIGHT.expanded).toBe(96);
      expect(CARD_MAX_HEIGHT).toBe(126);
    });

    it('clamps tierRadius <= 30 across all canonical and primer heights', () => {
      expect(tierRadius(70)).toBe(26);
      expect(tierRadius(96)).toBe(30);
      expect(tierRadius(112)).toBe(30);
      expect(tierRadius(126)).toBe(30);
      expect(PRIMER_PILL_HEIGHT.locationAlways).toBe(112);
      expect(PRIMER_PILL_HEIGHT.notifications).toBe(126);
    });

    it('buildNotificationGeometry stays strictly bounded within 375pt and 393pt viewports for all tiers and primer heights', () => {
      const viewports = [
        { width: 375, expectedCardWidth: 343, insetTop: 59 },
        { width: 393, expectedCardWidth: 361, insetTop: 59 },
      ];
      const heights = [
        TIER_HEIGHT.compact,
        TIER_HEIGHT.standard,
        TIER_HEIGHT.expanded,
        PRIMER_PILL_HEIGHT.locationAlways,
        PRIMER_PILL_HEIGHT.notifications,
      ];

      viewports.forEach(({ width: screenWidth, expectedCardWidth, insetTop }) => {
        heights.forEach((cardHeight) => {
          const cardRadius = tierRadius(cardHeight);
          const layout = getNotificationLayout({
            width: screenWidth,
            insetTop,
            cardHeight,
            cardRadius,
          });

          expect(layout.cardWidth).toBe(expectedCardWidth);
          expect(layout.canvasHeight).toBeGreaterThanOrEqual(layout.cardTop + cardHeight);

          // Test at resting state (drop = 1, expand = 1)
          const restingGeometry = buildNotificationGeometry({
            drop: 1,
            expand: 1,
            layout,
          });

          expect(restingGeometry.height).toBe(cardHeight);
          expect(restingGeometry.width).toBe(expectedCardWidth);
          expect(restingGeometry.width).toBeLessThanOrEqual(screenWidth);
          expect(restingGeometry.radius).toBeGreaterThan(0);
          expect(restingGeometry.radius).toBeLessThanOrEqual(30);
          expect(restingGeometry.radius).toBeLessThanOrEqual(cardHeight / 2);

          // Test at droplet formation (drop = 0.5, expand = 0)
          const midGeometry = buildNotificationGeometry({
            drop: 0.5,
            expand: 0,
            layout,
          });

          expect(midGeometry.width).toBeGreaterThan(0);
          expect(midGeometry.height).toBeGreaterThan(0);
        });
      });
    });
  });
});
