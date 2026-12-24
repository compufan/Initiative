import { tr, type SprachWahl } from '../../lib/sprache.js';

/** Jede Sprache heisst in sich selbst – so findet man auch aus der falschen heraus. */
export const SPRACH_NAMEN: { value: SprachWahl; label: string; icon: string }[] = [
  { value: 'auto', label: tr('Automatisch'), icon: '🌐' },
  { value: 'de', label: 'Deutsch', icon: 'DE' },
  { value: 'en', label: 'English', icon: 'EN' },
];
