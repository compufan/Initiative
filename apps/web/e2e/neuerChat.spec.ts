import { expect, request, test } from '@playwright/test';

/** Gemeldet: Beim Anlegen einer Gruppe standen nur die da, mit denen es schon einen Chat gab. */
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

test('neuer Chat und neue Gruppe zeigen sofort alle Mitglieder', async ({ page }) => {
  const http = await request.newContext();
  const n = Math.random().toString(36).slice(2, 8);
  const konto = async (name: string) =>
    (
      await http.post(`${API}/auth/register`, {
        data: { username: `${name}${n}`, password: 'passwort123', displayName: `${name} ${n}` },
      })
    ).json();
  const ich = await konto('mgich');
  await konto('mgfremd');
  await page.addInitScript(
    ({ s }) => {
      if (localStorage.getItem('initiative.tokens')) return;
      localStorage.setItem(
        'initiative.tokens',
        JSON.stringify({
          accessToken: s.accessToken,
          refreshToken: s.refreshToken,
          expiresAt: Date.now() + 3_600_000,
        }),
      );
      localStorage.setItem(`initiative.ersteSchritte.${s.user.id}`, 'gesehen');
    },
    { s: ich },
  );
  await page.goto('/chats');
  await page.getByRole('button', { name: 'Neuer Chat' }).click();
  const blatt = page.getByRole('dialog');
  // Direkt: ohne zu tippen in der Liste.
  await expect(blatt.getByRole('button', { name: new RegExp(`mgfremd ${n}`) })).toHaveCount(1);
  // Gruppe: ebenso, und „Alle auswählen“ nimmt die Gefilterten.
  await blatt.getByRole('tab', { name: 'Gruppe' }).click();
  await expect(blatt.getByRole('checkbox', { name: `mgfremd ${n}` })).toHaveCount(1);
  await blatt.getByPlaceholder('Mitglieder suchen').fill(`mgfremd ${n}`);
  await blatt.getByRole('button', { name: 'Alle auswählen' }).click();
  await expect(blatt.getByText('1 Person', { exact: true })).toBeVisible();
  await expect(blatt.getByRole('checkbox', { name: `mgfremd ${n}` })).toBeChecked();
});
