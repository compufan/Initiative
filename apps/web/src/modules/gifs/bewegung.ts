/** „Bewegung reduzieren“ im System gewählt? Dann spielen GIFs erst auf Tippen. */
export function bewegungReduziert(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}
