-- Push-Abos und Fernseher gehören zu der Sitzung (dem Gerät), die sie
-- eingerichtet hat, und enden mit ihr: „Gerät abmelden“, Abmelden, neues
-- Passwort. Vorher bekam ein verlorenes Telefon weiter Mitteilungen, und ein
-- Fernseher zeigte bis zu zwölf Stunden weiter.
--
-- `sitzung_id` ist die Kette aus `refresh_tokens.sitzung_id`. Kein
-- Fremdschlüssel: Die Sitzung liegt in der Heimat-Instanz des Kontos, also
-- womöglich in einem anderen Schema. Leer bei allem von vorher – ein Abo
-- bekommt seine Sitzung beim nächsten Start der App.
--
-- Läuft in jedem Schema einer Instanz: Tabellennamen ohne Schema.

alter table push_subscriptions add column if not exists sitzung_id uuid;
create index if not exists push_subscriptions_sitzung_idx
  on push_subscriptions (sitzung_id) where sitzung_id is not null;

alter table fernsehsitzungen add column if not exists sitzung_id uuid;
