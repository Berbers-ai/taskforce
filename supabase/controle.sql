-- TaskForce: veiligheidscontrole (alleen lezen, verandert niets)
-- Plak in Supabase → SQL Editor → New query → Run. Elke regel hoort "OK" te tonen.

with
open_rls as (   -- tabellen zonder Row Level Security
  select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
),
open_policies as (   -- policies die iedereen alles laten doen
  select tablename || ' (' || policyname || ')' as x from pg_policies
  where schemaname = 'public'
    and (roles && array['public', 'anon', 'authenticated']::name[])
    and (coalesce(qual, 'true') = 'true' or coalesce(with_check, 'true') = 'true')
),
table_rights as (   -- rechtstreekse tabelrechten voor de app-rollen
  select distinct table_name || ': ' || grantee as x from information_schema.role_table_grants
  where table_schema = 'public' and grantee in ('anon', 'authenticated')
),
anon_functions as (   -- functies die de app (anon) mag aanroepen
  select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
),
unexpected_functions as (
  select proname from anon_functions
  where proname not in ('tf_create_list', 'tf_get_tasks', 'tf_add_task', 'tf_update_task', 'tf_delete_tasks', 'tf_rotate_key', 'tf_move_task', 'tf_changed')
),
definer_no_path as (   -- security definer zonder vaste search_path
  select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
),
realtime as (
  select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
)
select 1 as nr, 'Alle tabellen hebben Row Level Security' as controle,
  case when exists (select 1 from open_rls) then 'LET OP' else 'OK' end as status,
  coalesce((select string_agg(relname, ', ') from open_rls), '') as details
union all
select 2, 'Geen policies die iedereen alles toestaan',
  case when exists (select 1 from open_policies) then 'LET OP' else 'OK' end,
  coalesce((select string_agg(x, ', ') from open_policies), '')
union all
select 3, 'App kan geen tabellen rechtstreeks lezen/schrijven',
  case when exists (select 1 from table_rights) then 'LET OP' else 'OK' end,
  coalesce((select string_agg(x, ', ') from table_rights), '')
union all
select 4, 'App kan alleen de 8 TaskForce-functies aanroepen',
  case when exists (select 1 from unexpected_functions) then 'LET OP'
       when (select count(*) from anon_functions) = 8 then 'OK' else 'LET OP' end,
  coalesce((select string_agg(proname, ', ') from unexpected_functions), (select count(*) || ' functies' from anon_functions))
union all
select 5, 'Interne functies zijn afgeschermd',
  case when has_function_privilege('anon', 'public.tf_migrate_old()', 'execute')
         or has_function_privilege('anon', 'public.tf_list(text)', 'execute')
         or (to_regprocedure('public.tf_touch(uuid)') is not null and has_function_privilege('anon', 'public.tf_touch(uuid)', 'execute')) then 'LET OP' else 'OK' end, ''
union all
select 6, 'Functies met extra rechten hebben een vast zoekpad',
  case when exists (select 1 from definer_no_path) then 'LET OP' else 'OK' end,
  coalesce((select string_agg(proname, ', ') from definer_no_path), '')
union all
select 7, 'Oude tabel "tasks" niet meer live te volgen',
  case when exists (select 1 from realtime where tablename = 'tasks') then 'LET OP' else 'OK' end,
  coalesce((select 'live gevolgd: ' || string_agg(tablename, ', ') from realtime), 'geen tabellen live gevolgd')
union all
select 8, 'Sleutels worden alleen als hash bewaard',
  case when exists (select 1 from public.tf_lists where key_hash !~ '^[0-9a-f]{64}$') then 'LET OP' else 'OK' end,
  (select count(*) || ' lijst(en), ' from public.tf_lists) || (select count(*) || ' taken in de nieuwe tabel' from public.tf_tasks)
order by nr;
