import { describe, expect, it } from 'vitest';
import { createElement, type ComponentProps } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_MAIL_EINSTELLUNGEN, type SelfUserDto } from '@initiative/shared';
import { EmailEinstellungenCard } from './EmailEinstellungenCard.js';
import { mailEinstellungen, mailPatch, zusammenfassungZeit } from './mailEinstellungen.js';
import { exportToken } from './DatenexportScreen.js';

function nutzer(mail?: Partial<SelfUserDto['settings']['mail']>, bestaetigt = true): SelfUserDto {
  return {
    id: 'u1',
    username: 'anna',
    displayName: 'Anna',
    avatarUrl: null,
    bio: null,
    accent: '#000',
    lastSeenAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    calendarToken: 't',
    email: 'anna@beispiel.de',
    emailBestaetigt: bestaetigt,
    settings: {
      theme: 'system',
      marke: 'dezent',
      locale: 'de',
      notifications: { push: true, sound: true, previews: true },
      modules: {},
      privacy: { lastSeen: 'alle', online: 'alle', readReceipts: true, typing: true },
      ...(mail ? { mail: { ...DEFAULT_MAIL_EINSTELLUNGEN, ...mail } } : {}),
    },
  } as SelfUserDto;
}

describe('Mail-Einstellungen', () => {
  it('füllt Vorgaben für ältere Konten auf – alles Abschaltbare aus', () => {
    const e = mailEinstellungen(nutzer());
    expect(e.termine).toBe('aus');
    expect(e.zusammenfassung).toBe(false);
    expect(e.ausgaben).toBe(false);
    expect(e.verwaltung).toBe(true);
  });

  it('schickt nur die Änderung und die Zeitzone, wenn sie abweicht', () => {
    const e = mailEinstellungen(nutzer());
    expect(mailPatch(e, { ausgaben: true }, 'Europe/Berlin')).toEqual({ ausgaben: true });
    expect(mailPatch(e, { ausgaben: true }, 'Asia/Tokyo')).toEqual({
      ausgaben: true,
      zeitzone: 'Asia/Tokyo',
    });
    expect(mailPatch(e, { termine: 'selten' }, null)).toEqual({ termine: 'selten' });
  });

  it('beschreibt die Zeit der Zusammenfassung', () => {
    expect(zusammenfassungZeit(1, 18)).toBe('montags um 18 Uhr');
    expect(zusammenfassungZeit(7, 9)).toBe('sonntags um 9 Uhr');
  });

  it('liest den Export-Token aus dem Fragment', () => {
    expect(exportToken('#t=abc123')).toBe('abc123');
    expect(exportToken('')).toBeNull();
  });
});

/** Aufgeklappt – über den Link auf die Karte. */
const karte = (props: ComponentProps<typeof EmailEinstellungenCard>) =>
  createElement(
    MemoryRouter,
    { initialEntries: ['/#emails'] },
    createElement(EmailEinstellungenCard, props),
  );

describe('EmailEinstellungenCard', () => {
  it('zeigt Sicherheitshinweise fest an und die Zeitwahl nur mit Zusammenfassung', () => {
    let html = renderToStaticMarkup(
      karte({
        istAdmin: false,
        nutzer: nutzer({ zusammenfassung: false }),
      }),
    );
    expect(html).toContain('id="emails"');
    expect(html).toContain('Sicherheitshinweise');
    expect(html).toMatch(/aria-checked="true"[^>]*disabled/);
    expect(html).not.toContain('zusammenfassung-zeit');
    expect(html).not.toContain('Verwaltung');

    html = renderToStaticMarkup(
      karte({
        istAdmin: true,
        nutzer: nutzer({ zusammenfassung: true, zusammenfassungTag: 5 }),
      }),
    );
    expect(html).toContain('zusammenfassung-zeit');
    expect(html).toContain('freitags um 18 Uhr');
    expect(html).toContain('Verwaltung');
  });

  it('weist auf eine fehlende Bestätigung hin', () => {
    const html = renderToStaticMarkup(karte({ istAdmin: false, nutzer: nutzer(undefined, false) }));
    expect(html).toContain('Noch keine bestätigte Adresse');
  });
});
