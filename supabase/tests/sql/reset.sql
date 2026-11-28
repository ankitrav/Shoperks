-- Wipes everything the test build creates, so each DB test file starts from v1 prod shape.
drop extension if exists pg_cron cascade;
drop schema if exists app_private cascade;
drop schema if exists public cascade;
drop schema if exists vault cascade;
drop schema if exists net cascade;
drop schema if exists extensions cascade;
create schema public;
grant all on schema public to postgres;
grant usage on schema public to public;
