-- 3.6.3: a frame commander's dashboard – and the coordinator viewing as him – timed out ("canceling
-- statement due to statement timeout"). Every soldier in every count asked again which frameworks the
-- user commands (app.in_frame → app.frame_gafs → app.viewing_as, twice): thousands of times a screen.
-- Now asked once a call, and each row is a plain lookup against that list.
create or replace function app.in_gafs(p_soldier uuid, p_gafs uuid[]) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from soldiers s where s.id = p_soldier and s.gaf_id = any (p_gafs))
$$;
revoke all on function app.in_gafs(uuid, uuid[]) from public, anon;

do $mig$
declare
  f text;
  d text;
  n int;
begin
  foreach f in array array['public.unit_kpis(boolean)', 'public.unit_dashboard(boolean)', 'app.dashboard_set(text,boolean)'] loop
    d := pg_get_functiondef(f::regprocedure);
    n := (length(d) - length(replace(d, 'app.in_frame(', ''))) / length('app.in_frame(');
    if n = 0 then raise exception '%: no app.in_frame', f; end if;
    d := regexp_replace(d, 'app\.in_frame\(([a-z_]+\.[a-z_]+)\)', 'app.in_gafs(\1, fg_)', 'g');
    if position('app.in_frame(' in d) > 0 then raise exception '%: app.in_frame left', f; end if;
    -- the list once: only for "mine" (else not used)
    if d ~ E'\\ndeclare\\M' then
      d := regexp_replace(d, E'\\ndeclare\\M', E'\ndeclare\n  fg_ uuid[] := case when p_mine then app.frame_gafs() else ''{}''::uuid[] end;');
    else
      d := regexp_replace(d, E'\\nbegin\\M', E'\ndeclare\n  fg_ uuid[] := case when p_mine then app.frame_gafs() else ''{}''::uuid[] end;\nbegin');
    end if;
    execute d;
  end loop;
end $mig$;
