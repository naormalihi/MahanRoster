-- 3.11.4: the version the health check compares (the spec is read in the repository).
update app.spec_document set version = '3.11.4', body = '', updated_at = now() where id = 1;
