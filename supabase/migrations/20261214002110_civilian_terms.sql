-- 3.9.0 – civilian wording: the messages and texts the server sends say עובד, סגן, מנהל מסגרת,
-- מנהל יחידה, זכאות לינה, תחילת/סיום העסקה. Function bodies are taken as they stand and only
-- the user-visible strings are replaced, so the logic is the same as before.
do $mig$
declare
  r record;
  def text;
  pair text[];
  pairs text[][] := array[
    array['אחראי השיבוצים או מ"מ אחר מאשר אותה', 'אחראי השיבוצים או סגן אחר מאשר אותה'],
    array['לא לבעלי ת״ש', 'לא לבעלי זכאות לינה'],
    array['משבצת ת"ש 7 – המנוע', 'משבצת לינה בבית – המנוע'],
    array['תפקיד אחראי שיבוצים, מפקד מסגרת או מפקד יחידה', 'תפקיד אחראי שיבוצים, מנהל מסגרת או מנהל יחידה'],
    array['רק אחראי השיבוצים או מ"מ מאפסים', 'רק אחראי השיבוצים או סגן מאפסים'],
    array['''מפקד המסגרת''', '''מנהל המסגרת'''],
    array['אין תפקיד מפקד מסגרת', 'אין תפקיד מנהל מסגרת'],
    array['ושל מפקדי מסגרות', 'ושל מנהלי מסגרות'],
    array['מפקדי מסגרות ומפקד היחידה', 'מנהלי מסגרות ומנהל היחידה'],
    array['אחראי השיבוצים, מ"מ או מפקד מסגרת פעיל', 'אחראי השיבוצים, סגן או מנהל מסגרת פעיל'],
    array['החייל לא נמצא', 'העובד לא נמצא'],
    array['''גיוס '' ||', '''תחילת העסקה '' ||'],
    array['''שחרור '' ||', '''סיום העסקה '' ||'],
    array['''ממלא מקום אחראי השיבוצים''', '''סגן אחראי השיבוצים''']
  ];
begin
  for r in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('app', 'public') and p.prokind = 'f'
       and p.proname in ('exemption_relieves', 'absence_decide', 'order_inversions', 'no_self_decision',
                         'grant_user_role', 'reset_user_mfa', 'my_contacts', 'set_commander_gaf',
                         'delete_user', 'create_user', 'set_soldier_contacts', 'assign_published',
                         'task_eligibility', 'potential_cell_why')
  loop
    def := pg_get_functiondef(r.oid);
    foreach pair slice 1 in array pairs loop
      def := replace(def, pair[1], pair[2]);
    end loop;
    execute def;
  end loop;
end
$mig$;

-- A default relief role keeps its old name only while the unit never renamed it.
update public.load_roles set name = 'כונן' where name = 'כונן מבצעי'
  and not exists (select 1 from public.load_roles where name = 'כונן');

-- 3.9.0 – the spec document is no longer read from the app. The row stays only for its version
-- (the health check compares the site and the database by it); its text is not kept here.
drop function if exists public.spec_document();
update app.spec_document set version = '3.9.0', body = '', updated_at = now() where id = 1;
