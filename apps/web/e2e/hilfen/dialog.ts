import type { Page } from '@playwright/test';

/**
 * Den obersten Dialog mit Esc schliessen und warten, bis sein
 * Verlaufseintrag weg ist (`lib/dialogVerlauf.ts` ruft dafür `back()`). Ein
 * `goto` mittendrin bräche mit `ERR_ABORTED` ab.
 */
export async function dialogZu(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => !(window.history.state as Record<string, unknown> | null)?.initiativeDialog,
  );
}
