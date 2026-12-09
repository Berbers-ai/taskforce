\set ON_ERROR_STOP off
\set VERBOSITY terse
set role anon;
\echo '--- 1. oude tabel lezen'
select count(*) from public.tasks;
\echo '--- 2. nieuwe tabellen lezen'
select count(*) from public.tf_tasks;
select count(*) from public.tf_lists;
\echo '--- 3. rechtstreeks schrijven'
insert into public.tf_tasks(list_id,day,text) select id, current_date, 'hack' from public.tf_lists limit 1;
delete from public.tasks;
\echo '--- 4. functies met foute of geen sleutel'
select * from tf_get_tasks('');
select * from tf_get_tasks(repeat('0',64));
select * from tf_get_tasks('x'' or 1=1 --');
select tf_delete_tasks(repeat('a',64), array[gen_random_uuid()]);
select tf_rotate_key(repeat('b',64));
\echo '--- 5. interne functies'
select tf_list(repeat('0',64));
select * from tf_migrate_old();
select tf_new_key();
\echo '--- 6. nieuwe lijst maken mag, en werkt alleen met eigen sleutel'
select tf_create_list() as k \gset
select count(*) as eigen_lijst_leeg from tf_get_tasks(:'k');
select text from tf_add_task(:'k', current_date, '  Mijn taak  ');
select count(*) as nog_steeds_eigen from tf_get_tasks(:'k');
\echo '--- 7. nieuwe functies: verplaatsen en wijzigingscheck alleen met eigen sleutel'
select tf_move_task(repeat('c',64), gen_random_uuid(), current_date);
select tf_changed(repeat('d',64));
select tf_touch(gen_random_uuid());
select tf_changed(:'k') is not null as wijzigingscheck_werkt;
