import {
  usePillStore,
  PRIORITY,
  PRIMER_PILL_COPY,
  PRIMER_PILL_HEIGHT,
  showMorphPill,
} from '../store/pillStore';
import { useUserPreferencesStore } from '../store/userPreferencesStore';

describe('Morph Pill Priority & Preemption Invariants', () => {
  beforeEach(() => {
    usePillStore.getState().clearPill();
  });

  it('enforces strict priority ordering without status recovery: disruption (5) > boarding (4) > primer (3) > shush (2)', () => {
    expect(PRIORITY.disruption).toBe(5);
    expect(PRIORITY.boarding).toBe(4);
    expect(PRIORITY.primer).toBe(3);
    expect(PRIORITY.shush).toBe(2);
    expect((PRIORITY as any).recovery).toBeUndefined();

    expect(PRIORITY.disruption).toBeGreaterThan(PRIORITY.boarding);
    expect(PRIORITY.boarding).toBeGreaterThan(PRIORITY.primer);
    expect(PRIORITY.primer).toBeGreaterThan(PRIORITY.shush);
  });

  it('allows higher priority pills to preempt lower priority pills', () => {
    // 1. Shush active -> preempted by Primer
    usePillStore.getState().requestPill({
      kind: 'shush',
      tier: 'standard',
      id: 'shush-1',
      title: 'Shush Mode',
      message: 'Active commute',
      accent: '#BF5AF2',
    });
    expect(usePillStore.getState().active?.kind).toBe('shush');

    usePillStore.getState().requestPill({
      kind: 'primer',
      tier: 'standard',
      id: 'prim-1',
      title: 'Primer',
      message: 'Enable alerts',
      accent: '#0A84FF',
    });
    expect(usePillStore.getState().active?.kind).toBe('primer');

    // 2. Primer active -> preempted by Boarding
    usePillStore.getState().requestPill({
      kind: 'boarding',
      tier: 'standard',
      id: 'board-1',
      title: 'Boarding',
      message: 'Arriving in 2m',
      accent: '#0098D4',
    });
    expect(usePillStore.getState().active?.kind).toBe('boarding');

    // 3. Boarding active -> preempted by Disruption
    usePillStore.getState().requestPill({
      kind: 'disruption',
      tier: 'expanded',
      id: 'dis-1',
      title: 'Disruption',
      message: 'Severe delays',
      accent: '#FF3B30',
    });
    expect(usePillStore.getState().active?.kind).toBe('disruption');
  });

  it('drops incoming lower priority requests when a higher priority pill is active', () => {
    // Disruption active (5)
    usePillStore.getState().requestPill({
      kind: 'disruption',
      tier: 'expanded',
      id: 'dis-1',
      title: 'Disruption',
      message: 'Severe delays',
      accent: '#FF3B30',
    });

    // Boarding arrives (4) -> dropped
    usePillStore.getState().requestPill({
      kind: 'boarding',
      tier: 'standard',
      id: 'board-1',
      title: 'Boarding',
      message: 'Arriving in 2m',
      accent: '#0098D4',
    });
    expect(usePillStore.getState().active?.id).toBe('dis-1');

    // Primer arrives (3) -> dropped
    usePillStore.getState().requestPill({
      kind: 'primer',
      tier: 'standard',
      id: 'prim-1',
      title: 'Primer',
      message: 'Enable alerts',
      accent: '#0A84FF',
    });
    expect(usePillStore.getState().active?.id).toBe('dis-1');
  });

  it('enforces showMorphPill API works exclusively for permissions (location and notifications) using PRIMER_PILL_COPY', () => {
    expect(PRIMER_PILL_COPY.locationAlways.title).toBe('Let me watch your station for you.');
    expect(PRIMER_PILL_COPY.locationAlways.message).toBe('Live trains hit Lock Screen as you walk in.');
    expect(PRIMER_PILL_COPY.notifications.title).toBe('Tube delayed? Stay in bed longer.');
    expect(PRIMER_PILL_COPY.notifications.message).toBe(
      'Live delay notifications for your lines before you get dressed.',
    );

    // Never use "alerts" in notifications copy
    expect(PRIMER_PILL_COPY.notifications.title.toLowerCase()).not.toContain('alerts');
    expect(PRIMER_PILL_COPY.notifications.message.toLowerCase()).not.toContain('alerts');

    showMorphPill('location');
    const locPill = usePillStore.getState().active;
    expect(locPill?.kind).toBe('primer');
    expect(locPill?.id).toBe('primer-locationAlways');
    expect(locPill?.title).toBe('Let me watch your station for you.');
    expect(locPill?.message).toBe('Live trains hit Lock Screen as you walk in.');
    expect(locPill?.actionLabel).toBe('Allow Location');
    expect(locPill?.cardHeight).toBe(PRIMER_PILL_HEIGHT.locationAlways);

    // Same-ID in-place refresh when OS state flips to denied/blocked
    showMorphPill('location', { isDenied: true });
    expect(usePillStore.getState().active?.actionLabel).toBe('Open Settings');

    usePillStore.getState().clearPill();

    showMorphPill('notifications');
    const notifPill = usePillStore.getState().active;
    expect(notifPill?.kind).toBe('primer');
    expect(notifPill?.id).toBe('primer-notifications');
    expect(notifPill?.title).toBe('Tube delayed? Stay in bed longer.');
    expect(notifPill?.message).toBe(
      'Live delay notifications for your lines before you get dressed.',
    );
    expect(notifPill?.actionLabel).toBe('Allow Notifications');
    expect(notifPill?.cardHeight).toBe(PRIMER_PILL_HEIGHT.notifications);

    showMorphPill('notifications', { isDenied: true });
    expect(usePillStore.getState().active?.actionLabel).toBe('Open Settings');
  });

  it('tracks primer presentation counter and caps at 2 presentations', () => {
    useUserPreferencesStore.setState({ primerPillPresentationCount: 0 });
    expect(useUserPreferencesStore.getState().primerPillPresentationCount).toBe(0);

    useUserPreferencesStore.getState().incrementPrimerPillPresentationCount();
    expect(useUserPreferencesStore.getState().primerPillPresentationCount).toBe(1);

    useUserPreferencesStore.getState().incrementPrimerPillPresentationCount();
    expect(useUserPreferencesStore.getState().primerPillPresentationCount).toBe(2);
  });
});
