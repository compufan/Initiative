-- Über den älteren Verlauf entscheidet jetzt EIN Admin des Chats statt aller
-- Mitglieder (`services::verlauf`).
--
-- Offene Anträge von vorher: Hat ein Admin schon zugestimmt, ist die Sache nach
-- der neuen Regel entschieden – sonst hinge der Antrag, weil diese Person ihre
-- Stimme schon abgegeben hat. Eine Anweisung, damit Freigabe und Status
-- nicht auseinanderfallen.
with erledigt as (
  update verlaufsantraege a set status = 'angenommen', entschieden_at = now()
   where a.status = 'offen'
     and exists (
       select 1 from verlaufsstimmen s
         join conversation_members m
           on m.conversation_id = a.conversation_id and m.user_id = s.user_id
        where s.antrag_id = a.id and s.zustimmung
          and s.user_id <> a.antragsteller and m.role in ('owner', 'admin'))
  returning a.conversation_id, a.antragsteller
)
update conversation_members cm
   set sieht_ab = cm.cleared_until,
       sieht_ab_vor_leeren = case when cm.cleared_until is null then cm.sieht_ab_vor_leeren end
  from erledigt e
 where cm.conversation_id = e.conversation_id and cm.user_id = e.antragsteller;

-- Was sonst an Stimmen zu offenen Anträgen da ist, zählt nicht mehr. Bliebe es
-- stehen, könnte jemand, der später Admin wird, nicht mehr abstimmen.
delete from verlaufsstimmen s
 using verlaufsantraege a
 where a.id = s.antrag_id and a.status = 'offen';
