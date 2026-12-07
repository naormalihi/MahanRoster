-- 3.6.4 – a run that repairs a published board: only the assignments that no longer hold move.
alter type job_kind add value if not exists 'repair';
