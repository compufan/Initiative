-- Sprache der Oberfläche je Konto (Deutsch oder Englisch).
--
--   * `sprache`: die eigene Wahl; `auto` heisst „wie mein Gerät“, `null`: noch
--     nie gewählt (gilt wie `auto`). Bestehende Konten bleiben damit, wie sie
--     sind: Auf einem deutschen Gerät ändert sich nichts.
--   * `sprache_geraet`: was das zuletzt benutzte Gerät spricht. Danach
--     richten sich Mitteilungen und Mails, wenn niemand gewählt hat.
alter table users
  add column if not exists sprache text
    check (sprache in ('auto', 'de', 'en')),
  add column if not exists sprache_geraet text not null default 'de'
    check (sprache_geraet in ('de', 'en'));
