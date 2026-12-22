-- Ende-zu-Ende-Verschlüsselung, Stufe 4: blinder Suchindex.
--
-- Je verschlüsselter Nachricht die HMAC ihrer Such-Token (ganze Wörter,
-- Wortanfänge, Trigramme – dieselben wie für Klartext, siehe
-- `packages/shared/src/suche/token.ts`), gerechnet auf dem Gerät mit dem
-- Suchschlüssel der Epoche. Der Server sieht Zufallswerte; er prüft bei der
-- Suche nur Gleichheit mit den HMAC, die das suchende Gerät mitschickt, und
-- wendet dieselben Zugriffsregeln an wie für Klartext.
--
-- Wiederholbar.

create table if not exists e2e_suchindex (
  message_id uuid not null references messages(id) on delete cascade,
  token text not null,
  primary key (message_id, token)
);
create index if not exists e2e_suchindex_token_idx on e2e_suchindex (token);
