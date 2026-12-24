import { expect, test, type Browser, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Tresor (Migration 0116): einrichten mit Passwort, Datei hochladen, sperren,
 * falsches und richtiges Passwort. Danach in einer gewöhnlichen Sammlung eine
 * Notiz, eine Sprachnotiz und ein Foto aus der (vorgetäuschten) Kamera.
 */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8Dwn4GBgYEJRMAAAA' +
    'PsAQVj3vJTAAAAAElFTkSuQmCC',
  'base64',
);

async function registrieren(browser: Browser): Promise<Page> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const page = await (await browser.newContext()).newPage();
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.getByRole('button', { name: /Noch kein Konto/ }).click();
  await page.getByLabel('Benutzername').fill(`tresor${suffix}`);
  await page.getByLabel('Anzeigename').fill(`Tresor ${suffix}`);
  await page.getByLabel('Passwort', { exact: true }).fill('passwort123');
  await page.getByRole('button', { name: 'Konto erstellen' }).click();
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible();
  return page;
}

async function verschluesselungEinrichten(page: Page): Promise<string> {
  await page.goto('/profil/einstellungen#verschluesselung');
  await page.getByRole('button', { name: 'Verschlüsselung einrichten' }).click();
  const feld = page.getByTestId('e2e-wiederherstellung');
  await expect(feld).toBeVisible({ timeout: 20_000 });
  const schluessel = ((await feld.inputValue().catch(() => null)) ?? (await feld.textContent()))!;
  await page.getByLabel('Ich habe den Schlüssel sicher notiert.').check();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByTestId('e2e-bereit')).toBeVisible();
  return schluessel.trim();
}

test('Tresor: Passwort, Hochladen, Sperren, falsches Passwort, Entsperren', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await registrieren(browser);
  const wh = await verschluesselungEinrichten(page);

  await page.goto('/dateien');
  await page
    .getByRole('button', { name: /Tresor/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/tresor$/);
  await expect(page.getByRole('heading', { name: 'Tresor einrichten' })).toBeVisible();
  await page.getByLabel('Tresor-Passwort', { exact: true }).fill('mein tresor 123');
  await page.getByLabel('Tresor-Passwort wiederholen').fill('mein tresor 123');
  await page.getByRole('textbox', { name: 'Wiederherstellungsschlüssel' }).fill(wh);
  await page.getByRole('button', { name: 'Tresor einrichten' }).click();
  await expect(page.getByText('🔐 Offen')).toBeVisible({ timeout: 30_000 });

  // Hochladen: ohne Häkchen – im Tresor gibt es nichts zu wählen.
  await page.getByRole('button', { name: 'Dateien hinzufügen' }).first().click();
  await expect(page.getByText(/Im Tresor: immer verschlüsselt/)).toBeVisible();
  await expect(page.getByTestId('upload-sucheAus')).toHaveCount(0);
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'geheim.png', mimeType: 'image/png', buffer: PNG });
  // Sind alle oben, schliesst sich das Blatt von selbst.
  const kachel = page.getByRole('list', { name: 'Inhalt des Tresors' }).getByText('geheim.png');
  await expect(kachel).toBeVisible({ timeout: 20_000 });

  // Der Server kennt den Namen nicht: In der Sammlungsliste steht nur Geheimtext.
  const namen = await page.evaluate(async () => {
    const t = JSON.parse(localStorage.getItem('initiative.tokens') ?? '{}') as {
      accessToken: string;
    };
    const kopf = { authorization: `Bearer ${t.accessToken}` };
    const liste = (await (await fetch('/api/v1/collections', { headers: kopf })).json()) as {
      items: { id: string; art: string }[];
    };
    const tresor = liste.items.find((c) => c.art === 'tresor')!;
    const r = await fetch(`/api/v1/collections/${tresor.id}/items`, { headers: kopf });
    return JSON.stringify(await r.json());
  });
  expect(namen).not.toContain('geheim');

  await page.getByRole('button', { name: 'Jetzt sperren' }).click();
  await expect(page.getByRole('heading', { name: /Tresor gesperrt/ })).toBeVisible();
  await expect(kachel).toHaveCount(0);

  await page.getByLabel('Tresor-Passwort').fill('falsch falsch');
  await page.getByRole('button', { name: 'Entsperren' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Das Passwort stimmt nicht.' }),
  ).toBeVisible({
    timeout: 20_000,
  });

  await page.getByLabel('Tresor-Passwort').fill('mein tresor 123');
  await page.getByRole('button', { name: 'Entsperren' }).click();
  await expect(kachel).toBeVisible({ timeout: 30_000 });

  // Neu laden = gesperrt (der Schlüssel lag nur im Speicher).
  await page.reload();
  await expect(page.getByRole('heading', { name: /Tresor gesperrt/ })).toBeVisible({
    timeout: 20_000,
  });
});

test('Sammlung: Notiz, Sprachnotiz und Foto direkt anlegen', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await registrieren(browser);
  const id = await page.evaluate(async () => {
    const t = JSON.parse(localStorage.getItem('initiative.tokens') ?? '{}') as {
      accessToken: string;
    };
    const r = await fetch('/api/v1/collections', {
      method: 'POST',
      headers: { authorization: `Bearer ${t.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Notizen' }),
    });
    return ((await r.json()) as { id: string }).id;
  });
  await page.goto(`/dateien/${id}`);

  const neu = page.getByRole('button', { name: 'Neu: Notiz, Sprachnotiz oder Aufnahme' });
  await neu.click();
  await page.getByRole('button', { name: 'Notiz', exact: true }).click();
  await page.getByLabel('Text der Notiz').fill('Einkaufsliste\nMilch\nBrot');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('.fil-tile', { hasText: 'Einkaufsliste' })).toBeVisible({
    timeout: 20_000,
  });

  // Bearbeiten: neue Fassung ersetzt die alte.
  await page.locator('.fil-tile', { hasText: 'Einkaufsliste' }).locator('.fil-tile-open').click();
  await expect(page.getByLabel('Text der Notiz')).toHaveValue(/Milch/, { timeout: 20_000 });
  await page.getByLabel('Text der Notiz').fill('Wocheneinkauf\nMilch');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('.fil-tile', { hasText: 'Wocheneinkauf' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator('.fil-tile', { hasText: 'Einkaufsliste' })).toHaveCount(0);

  // Sprachnotiz mit Text (vorgetäuschtes Mikrofon).
  await neu.click();
  await page.getByRole('button', { name: 'Sprachnotiz', exact: true }).click();
  await expect(page.getByRole('button', { name: /Aufnahme beenden/ })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByLabel('Text der Notiz').fill('Idee für Samstag');
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: /Aufnahme beenden/ }).click();
  await page.getByRole('button', { name: 'Speichern' }).click();
  const ton = page.locator('.fil-tile', { hasText: 'Idee für Samstag' });
  await expect(ton).toBeVisible({ timeout: 30_000 });
  await expect(ton).toContainText('▶');

  // Foto aus der Kamera (vorgetäuscht) – landet hier, nicht in einem Chat.
  await neu.click();
  await page.getByRole('button', { name: 'Foto aufnehmen', exact: true }).click();
  // Der Auslöser der Kamera heißt ebenso – er ist der jetzt sichtbare.
  await page.locator('.media-camera').getByRole('button', { name: 'Foto aufnehmen' }).click();
  await page.getByLabel('Titel').fill('Schnappschuss');
  await page.getByRole('button', { name: 'Ablegen' }).click();
  await expect(page.locator('.fil-tile', { hasText: 'Schnappschuss' })).toBeVisible({
    timeout: 30_000,
  });
});
