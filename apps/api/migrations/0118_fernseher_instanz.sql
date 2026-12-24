-- Ein Fernseher und mehrere Instanzen.
--
-- Der Fernseher öffnet `/tv` und weiss nichts von Instanzen: Seine Sitzung
-- entsteht in der ersten. Verbindet ihn jemand aus einer weiteren, liegt das
-- Programm dort – und hier steht, wo. Der Fernseher fragt dann in jener nach.
--
-- Nur die Nummer, kein Fremdschlüssel: `konten` liegt in einem anderen Schema
-- und eine Instanz darf gelöscht werden; dann gilt der Vermerk einfach nicht.
alter table fernsehsitzungen add column if not exists instanz_id integer;

comment on column fernsehsitzungen.instanz_id is
  'Nur in der ersten Instanz: In welcher weiteren das Programm liegt. null = hier.';
