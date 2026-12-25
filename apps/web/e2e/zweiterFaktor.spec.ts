import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Passkeys und zweiter Faktor im echten Browser.
 *
 * Passkeys über Chromiums virtuellen Authenticator (CDP `WebAuthn`): Er
 * verhält sich wie Face ID/Fingerabdruck, nur ohne Finger. Der TOTP-Code wird
 * hier mit `node:crypto` gerechnet – wie eine Authenticator-App.
 *
 * Wichtig: `PUBLIC_APP_URL` der API muss auf die Adresse dieser Seite zeigen,
 * sonst lehnt WebAuthn die Herkunft ab.
 */

function zugang(vorne: string) {
  const suffix = Math.random().toString(36).slice(2, 8);
  return { username: `${vorne}${suffix}`, password: 'passwort123', displayName: vorne };
}

async function registrieren(page: Page, konto: ReturnType<typeof zugang>) {
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.getByRole('button', { name: /Noch kein Konto/ }).click();
  await page.getByLabel('Benutzername').fill(konto.username);
  await page.getByLabel('Anzeigename').fill(konto.displayName);
  await page.getByLabel('Passwort', { exact: true }).fill(konto.password);
  await page.getByRole('button', { name: 'Konto erstellen' }).click();
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible();
}

async function abmelden(page: Page) {
  await page.goto('/profil');
  await page
    .getByRole('button', { name: /Abmelden/ })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Abmelden' }).click();
  await expect(page.getByRole('button', { name: 'Anmelden', exact: true })).toBeVisible();
}

async function virtuellerAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return cdp;
}

function base32(text: string): Buffer {
  const zeichen = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let puffer = 0;
  const aus: number[] = [];
  for (const z of text.replace(/\s+/g, '')) {
    puffer = (puffer << 5) | zeichen.indexOf(z);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      aus.push((puffer >> bits) & 0xff);
    }
  }
  return Buffer.from(aus);
}

/** RFC 6238: HMAC-SHA1 über den Zeitschritt, sechs Stellen. */
function totp(schluessel: string, versatz = 0): string {
  const schritt = Math.floor(Date.now() / 1000 / 30) + versatz;
  const zaehler = Buffer.alloc(8);
  zaehler.writeBigUInt64BE(BigInt(schritt));
  const summe = createHmac('sha1', base32(schluessel)).update(zaehler).digest();
  const stelle = summe[19]! & 0x0f;
  const zahl = summe.readUInt32BE(stelle) & 0x7fffffff;
  return String(zahl % 1_000_000).padStart(6, '0');
}

async function passkeyEinrichten(page: Page) {
  await page.goto('/profil/einstellungen#passkeys');
  const karte = page.locator('#passkeys');
  await karte.getByRole('button', { name: 'Dieses Gerät einrichten' }).click();
  await page.getByLabel('Dein Passwort').fill('passwort123');
  await page.getByRole('button', { name: 'Weiter', exact: true }).click();
  await expect(page.getByText('Gerät eingerichtet')).toBeVisible();
  await expect(karte.getByText('noch nicht benutzt')).toBeVisible();
  return karte;
}

/** Angemeldet: Das Formular ist weg (die App bleibt auf der zuletzt offenen Seite). */
async function angemeldet(page: Page) {
  await expect(page.getByLabel('Benutzername oder E-Mail')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

async function mitPasskeyAnmelden(page: Page, username: string) {
  await page.getByLabel('Benutzername oder E-Mail').fill(username);
  await page.getByRole('button', { name: /Mit diesem Gerät anmelden/ }).click();
  await angemeldet(page);
}

test('Passkey: einrichten, abmelden, damit anmelden, umbenennen, entfernen', async ({ page }) => {
  await virtuellerAuthenticator(page);
  const konto = zugang('pk');
  await registrieren(page, konto);

  await passkeyEinrichten(page);
  await abmelden(page);
  await mitPasskeyAnmelden(page, konto.username);

  await page.goto('/profil/einstellungen#passkeys');
  const karte = page.locator('#passkeys');
  await expect(karte.getByText(/zuletzt benutzt am/)).toBeVisible();

  await karte.getByRole('button', { name: /umbenennen/ }).click();
  const blatt = page.getByRole('dialog', { name: 'Passkey umbenennen' });
  await blatt.getByLabel('Bezeichnung').fill('Testrechner');
  await blatt.getByRole('button', { name: 'Speichern' }).click();
  await expect(karte.getByText('Testrechner')).toBeVisible();

  await karte.getByRole('button', { name: /entfernen/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Entfernen' }).click();
  await expect(page.getByText('Gerät entfernt')).toBeVisible();
  await expect(karte.getByText('Testrechner')).toHaveCount(0);

  // Keiner mehr hinterlegt – die Karte bietet wieder das Einrichten an. Dass
  // der Server den alten Schlüssel danach ablehnt, prüft
  // `apps/api/tests/zweiter_faktor.rs` (Chromiums virtueller Authenticator
  // wartet bei unbekannter Kennung bis zum Zeitablauf, statt abzulehnen).
  await expect(karte.getByRole('button', { name: 'Dieses Gerät einrichten' })).toBeVisible();
});

test('Zweiter Faktor: einschalten, Anmeldung mit Code, Passkey ohne Code, abschalten', async ({
  page,
}) => {
  await virtuellerAuthenticator(page);
  const konto = zugang('zf');
  await registrieren(page, konto);
  await passkeyEinrichten(page);

  // Einschalten.
  await page.goto('/profil/einstellungen#zweiter-faktor');
  const karte = page.locator('#zweiter-faktor');
  await karte.getByRole('button', { name: 'Einschalten' }).click();
  await karte.getByLabel('Dein Passwort').fill(konto.password);
  await karte.getByRole('button', { name: 'Weiter', exact: true }).click();
  await expect(karte.getByRole('img', { name: /QR-Code/ })).toBeVisible();
  const schluessel = (await karte.getByTestId('zf-schluessel').innerText()).trim();
  expect(schluessel.replace(/\s/g, '')).toHaveLength(32);
  await karte.getByLabel('Code aus der App').fill(totp(schluessel));
  await karte.getByRole('button', { name: 'Aktivieren' }).click();
  const codes = karte.getByTestId('zf-ersatzcodes').locator('li');
  await expect(codes).toHaveCount(10);
  const ersatzcode = (await codes.first().innerText()).trim();
  await karte.getByRole('button', { name: 'Ich habe sie gesichert' }).click();
  await expect(karte.getByTestId('zf-stand')).toContainText('Noch 10 von 10');

  // Anmeldung mit Passwort fragt nach dem Code.
  await abmelden(page);
  await page.getByLabel('Benutzername oder E-Mail').fill(konto.username);
  await page.getByLabel('Passwort').fill(konto.password);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  const feld = page.getByLabel('Code aus der Authenticator-App');
  await expect(feld).toBeVisible();
  await feld.fill('000000');
  await page.getByRole('button', { name: 'Bestätigen' }).click();
  await expect(page.getByRole('alert')).toContainText('Der Code stimmt nicht');
  // Der nächste Zeitschritt – der der Aktivierung gilt nicht noch einmal.
  await feld.fill(totp(schluessel, 1));
  await page.getByRole('button', { name: 'Bestätigen' }).click();
  await angemeldet(page);

  // Passkey: kein Code nötig.
  await abmelden(page);
  await mitPasskeyAnmelden(page, konto.username);

  // Abschalten mit Passwort und Ersatzcode.
  await page.goto('/profil/einstellungen#zweiter-faktor');
  await karte.getByRole('button', { name: 'Abschalten' }).click();
  await karte.getByLabel('Dein Passwort').fill(konto.password);
  await karte.getByLabel('Code aus der App oder Ersatzcode').fill(ersatzcode);
  await karte.getByRole('button', { name: 'Zweiten Faktor abschalten' }).click();
  await expect(page.getByText('Zweiter Faktor abgeschaltet')).toBeVisible();
  await expect(karte.getByRole('button', { name: 'Einschalten' })).toBeVisible();

  // Wieder ohne Code.
  await abmelden(page);
  await page.getByLabel('Benutzername oder E-Mail').fill(konto.username);
  await page.getByLabel('Passwort').fill(konto.password);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await angemeldet(page);
});
