-- TaskForce (blauw): database dichtzetten
-- Plak dit hele script in Supabase → SQL Editor → New query → Run.
-- Onderaan krijg je je persoonlijke link. Bewaar die: wie de link heeft, kan de lijst openen.
-- Het script kan veilig opnieuw worden uitgevoerd; dan krijg je een nieuwe link en werkt de oude niet meer.
--
-- Hoe het werkt:
--  * Elke lijst heeft een lange geheime sleutel (zit in de link). In de database staat alleen een hash.
--  * De app kan de tabellen niet meer rechtstreeks lezen of schrijven, alleen via de functies hieronder,
--    en die controleren steeds de sleutel.
--  * De oude, open tabel "tasks" gaat op slot en blijft als reservekopie bewaard.

-- ============ Tabellen ============
create table if not exists public.tf_lists (
  id uuid primary key default gen_random_uuid(),
  key_hash text not null unique,
  migrated boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.tf_tasks (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null references public.tf_lists on delete cascade,
  day date not null,
  text text not null check (char_length(text) between 1 and 500),
  done boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists tf_tasks_list_day_idx on public.tf_tasks (list_id, day);
-- Moment van de laatste wijziging per lijst, zodat de app snel ziet dat er iets veranderd is
alter table public.tf_lists add column if not exists changed_at timestamptz not null default now();

-- Geen rechtstreekse toegang vanuit de app
alter table public.tf_lists enable row level security;
alter table public.tf_tasks enable row level security;
revoke all on public.tf_lists, public.tf_tasks from anon, authenticated;

-- ============ Hulpfuncties (intern) ============
create or replace function public.tf_hash(k text)
returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(coalesce(k, ''), 'UTF8')), 'hex');
$$;

create or replace function public.tf_new_key()
returns text language sql volatile set search_path = '' as $$
  select replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
$$;

-- Geeft de lijst bij een sleutel, of een fout als de sleutel niet klopt
create or replace function public.tf_list(k text)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare lid uuid;
begin
  if k is null or k !~ '^[0-9a-f]{64}$' then raise exception 'Ongeldige sleutel' using errcode = '42501'; end if;
  select id into lid from public.tf_lists where key_hash = public.tf_hash(k);
  if lid is null then raise exception 'Ongeldige sleutel' using errcode = '42501'; end if;
  return lid;
end $$;

create or replace function public.tf_touch(lid uuid)
returns void language sql volatile security definer set search_path = '' as $$
  update public.tf_lists set changed_at = clock_timestamp() where id = lid;
$$;

-- ============ Functies voor de app ============
-- Nieuwe, lege lijst. Geeft de sleutel terug (die wordt nergens bewaard).
create or replace function public.tf_create_list()
returns text language plpgsql volatile security definer set search_path = '' as $$
declare k text := public.tf_new_key();
begin
  if (select count(*) from public.tf_lists where created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Even te druk, probeer het later opnieuw';
  end if;
  insert into public.tf_lists (key_hash) values (public.tf_hash(k));
  return k;
end $$;

create or replace function public.tf_get_tasks(k text)
returns table (id uuid, day date, text text, done boolean, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select t.id, t.day, t.text, t.done, t.created_at from public.tf_tasks t
  where t.list_id = public.tf_list(k) and t.day >= current_date - 60
  order by t.created_at;
$$;

-- p_id: id die de app zelf kiest, zodat dubbel versturen (bijv. na offline) geen dubbele taak geeft
drop function if exists public.tf_add_task(text, date, text);
create or replace function public.tf_add_task(k text, p_day date, p_text text, p_id uuid default null)
returns table (id uuid, day date, text text, done boolean, created_at timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare lid uuid := public.tf_list(k); nid uuid := coalesce(p_id, gen_random_uuid());
begin
  if (select count(*) from public.tf_tasks where list_id = lid) >= 5000 then raise exception 'Lijst is vol'; end if;
  insert into public.tf_tasks (id, list_id, day, text)
    values (nid, lid, p_day, left(trim(p_text), 500))
    on conflict on constraint tf_tasks_pkey do nothing;
  perform public.tf_touch(lid);
  return query select t.id, t.day, t.text, t.done, t.created_at from public.tf_tasks t where t.id = nid and t.list_id = lid;
end $$;

create or replace function public.tf_update_task(k text, p_id uuid, p_text text default null, p_done boolean default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare lid uuid := public.tf_list(k);
begin
  update public.tf_tasks set
    text = coalesce(nullif(left(trim(p_text), 500), ''), text),
    done = coalesce(p_done, done)
  where id = p_id and list_id = lid;
  perform public.tf_touch(lid);
end $$;

create or replace function public.tf_delete_tasks(k text, p_ids uuid[])
returns void language plpgsql volatile security definer set search_path = '' as $$
declare lid uuid := public.tf_list(k);
begin
  delete from public.tf_tasks where id = any (p_ids) and list_id = lid;
  perform public.tf_touch(lid);
end $$;

-- Taak naar een andere dag verplaatsen (bijv. "naar morgen"), optioneel meteen afvinken
create or replace function public.tf_move_task(k text, p_id uuid, p_day date, p_done boolean default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare lid uuid := public.tf_list(k);
begin
  if p_day < current_date - 366 or p_day > current_date + 3660 then raise exception 'Ongeldige datum'; end if;
  update public.tf_tasks set day = p_day, done = coalesce(p_done, done) where id = p_id and list_id = lid;
  perform public.tf_touch(lid);
end $$;

-- Wanneer is de lijst voor het laatst gewijzigd? (licht, voor snel verversen)
create or replace function public.tf_changed(k text)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select changed_at from public.tf_lists where id = public.tf_list(k);
$$;

-- Nieuwe link maken: de oude sleutel werkt daarna niet meer
create or replace function public.tf_rotate_key(k text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare lid uuid := public.tf_list(k); nk text := public.tf_new_key();
begin
  update public.tf_lists set key_hash = public.tf_hash(nk) where id = lid;
  return nk;
end $$;

-- Rechten: alleen de app-functies zijn aan te roepen
revoke execute on function public.tf_hash(text), public.tf_new_key(), public.tf_list(text), public.tf_touch(uuid),
  public.tf_move_task(text, uuid, date, boolean), public.tf_changed(text),
  public.tf_create_list(), public.tf_get_tasks(text), public.tf_add_task(text, date, text, uuid),
  public.tf_update_task(text, uuid, text, boolean), public.tf_delete_tasks(text, uuid[]), public.tf_rotate_key(text)
  from public;
grant execute on function public.tf_create_list(), public.tf_get_tasks(text), public.tf_add_task(text, date, text, uuid),
  public.tf_update_task(text, uuid, text, boolean), public.tf_delete_tasks(text, uuid[]), public.tf_rotate_key(text),
  public.tf_move_task(text, uuid, date, boolean), public.tf_changed(text)
  to anon, authenticated;
-- Supabase geeft nieuwe functies automatisch aan anon/authenticated: hulpfuncties expliciet afschermen
revoke execute on function public.tf_hash(text), public.tf_new_key(), public.tf_list(text), public.tf_touch(uuid) from anon, authenticated;

-- ============ Oude tabel overzetten en op slot ============
-- Alleen hier in de SQL Editor aan te roepen. Zet de taken uit de oude tabel "tasks" over (één keer)
-- en geeft een link terug. Opnieuw uitvoeren maakt een nieuwe link voor die lijst.
drop function if exists public.tf_migrate_old();
create or replace function public.tf_migrate_old()
returns table (jouw_link text, taken_in_lijst bigint) language plpgsql volatile security definer set search_path = '' as $$
declare lid uuid; k text := public.tf_new_key(); p record;
begin
  select id into lid from public.tf_lists where migrated limit 1;
  if lid is null then
    insert into public.tf_lists (key_hash, migrated) values (public.tf_hash(k), true) returning id into lid;
    if to_regclass('public.tasks') is not null then
      execute $q$
        insert into public.tf_tasks (list_id, day, text, done, created_at)
        select $1, date::text::date, left(trim(text), 500), coalesce(done, false), coalesce(created_at, now())
        from public.tasks
        where date is not null and text is not null and trim(text) <> ''
      $q$ using lid;
    end if;
  else
    update public.tf_lists set key_hash = public.tf_hash(k) where id = lid;
  end if;

  -- Oude tabel op slot: geen policies, geen rechten, niet meer live te volgen
  if to_regclass('public.tasks') is not null then
    execute 'alter table public.tasks enable row level security';
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'tasks' loop
      execute format('drop policy %I on public.tasks', p.policyname);
    end loop;
    execute 'revoke all on public.tasks from anon, authenticated';
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tasks') then
      execute 'alter publication supabase_realtime drop table public.tasks';
    end if;
  end if;
  return query select 'https://berbers-ai.github.io/taskforce/#key=' || k,
    (select count(*) from public.tf_tasks where list_id = lid);
end $$;
revoke execute on function public.tf_migrate_old() from public, anon, authenticated;

-- ============ Jouw link ============
select * from public.tf_migrate_old();
