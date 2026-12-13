with objs as (
  select 'function' as kind, n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' as name,
         md5(pg_get_functiondef(p.oid)) as sig
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public','app') and p.prokind in ('f','p')
  union all
  select 'fn_acl', n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',
         md5(coalesce((select string_agg(a, ',' order by a) from unnest(p.proacl::text[]) a where a ~ '^(anon|authenticated|service_role|)=' ), ''))
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public','app') and p.prokind in ('f','p')
  union all
  select 'column', table_schema||'.'||table_name||'.'||column_name,
         md5(concat_ws('|', data_type, udt_name, is_nullable, column_default, ordinal_position))
  from information_schema.columns where table_schema in ('public','app')
  union all
  select 'constraint', n.nspname||'.'||c.relname||'.'||con.conname, md5(pg_get_constraintdef(con.oid))
  from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public','app')
  union all
  select 'index', schemaname||'.'||indexname, md5(indexdef) from pg_indexes where schemaname in ('public','app')
  union all
  select 'policy', schemaname||'.'||tablename||'.'||policyname,
         md5(concat_ws('|', permissive, roles::text, cmd, qual, with_check)) from pg_policies where schemaname in ('public','app')
  union all
  select 'trigger', n.nspname||'.'||c.relname||'.'||t.tgname, md5(pg_get_triggerdef(t.oid))
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where not t.tgisinternal and (n.nspname in ('public','app') or (n.nspname = 'auth' and t.tgname not like 'RI_%' and c.relname = 'users'))
  union all
  select 'view', schemaname||'.'||viewname, md5(definition) from pg_views where schemaname in ('public','app')
  union all
  select 'enum', n.nspname||'.'||t.typname, md5(string_agg(e.enumlabel, ',' order by e.enumsortorder))
  from pg_type t join pg_enum e on e.enumtypid = t.oid join pg_namespace n on n.oid = t.typnamespace
  where n.nspname in ('public','app') group by 1, 2
  union all
  select 'table_acl', table_schema||'.'||table_name||'.'||grantee,
         md5(string_agg(privilege_type, ',' order by privilege_type))
  from information_schema.role_table_grants
  where table_schema in ('public','app') and grantee in ('anon','authenticated','service_role') group by 1, 2
  union all
  select 'col_acl', table_schema||'.'||table_name||'.'||grantee,
         md5(string_agg(column_name||':'||privilege_type, ',' order by column_name, privilege_type))
  from information_schema.column_privileges
  where table_schema in ('public','app') and grantee in ('anon','authenticated')
    and (table_schema, table_name, grantee, privilege_type) not in (
      select table_schema, table_name, grantee, privilege_type from information_schema.role_table_grants)
  group by 1, 2
  union all
  select 'rls', n.nspname||'.'||c.relname, md5(c.relrowsecurity::text||c.relforcerowsecurity::text)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public','app') and c.relkind = 'r'
  union all
  select 'realtime', 'publication.'||schemaname||'.'||tablename, 'x' from pg_publication_tables where pubname = 'supabase_realtime'
)
select kind, count(*) as n, md5(string_agg(name||E'\t'||sig, E'\n' order by name||E'\t'||sig collate "C")) as h from objs group by kind order by kind;
