-- 3.4.12: the worker keeps the "שלא לפי התור" check after a run (3.3.0) – its role may run it.
-- Without the grant it was refused ("permission denied for function refresh_inversion_cache"),
-- and the draft screen checked it again on every open.
grant execute on function public.refresh_inversion_cache(uuid) to mahan_solver;
grant execute on function public.inversion_cache(uuid) to mahan_solver;
