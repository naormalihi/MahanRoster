-- 3.6.2: "שגיאות אצל עובדים" – one or two errors in a week are yellow (worth a look), red from three.
-- (A screen of another version, after an update, now reloads instead of breaking.)
do $mig$
declare d text;
begin
  d := pg_get_functiondef('app.health_rows(text)'::regprocedure);
  d := replace(d, $s$    state := 'bad'; value := n || ' השבוע · ' || m || ' סוגים';$s$,
                  $s$    state := case when n >= 3 then 'bad' else 'warn' end; value := n || ' השבוע · ' || m || ' סוגים';$s$);
  if position($s$case when n >= 3 then 'bad' else 'warn' end$s$ in d) = 0 then
    raise exception 'health_rows: the errors row was not changed';
  end if;
  execute d;
end $mig$;
