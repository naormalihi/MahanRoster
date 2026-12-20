-- 3.11.5 (the swaps window) went out without the version the health check compares.
update app.spec_document set version = '3.11.5', body = '', updated_at = now() where id = 1;
