#!/usr/bin/env bash
# Lokale veiligheidstest: installeert supabase/beveiliging.sql op een kopie die zich gedraagt als Supabase,
# draait supabase/controle.sql en probeert in te breken als buitenstaander. Raakt de echte database niet.
# Gebruik: bash tests/security/run.sh   (vereist PostgreSQL 14+ lokaal)
set -uo pipefail
cd "$(dirname "$0")/../.."
DB=tf_veiligheidstest
PSQL="psql -X -q -d $DB"
as_pg() { if [ "$(id -un)" = postgres ]; then bash -c "$1"; else su postgres -c "$1"; fi; }
fail=0; ok() { echo "OK      $1"; }; bad() { echo "LET OP  $1"; fail=1; }

as_pg "psql -X -q -c 'drop database if exists $DB' -c 'create database $DB'" >/dev/null 2>&1 || { echo "Geen PostgreSQL beschikbaar"; exit 2; }
as_pg "$PSQL -f tests/security/supabase-mock.sql" >/dev/null 2>&1
as_pg "$PSQL" >/dev/null 2>&1 <<'SQL'
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
create table public.tasks (id uuid primary key default gen_random_uuid(), date text, text text, done boolean default false, created_at timestamptz default now());
alter table public.tasks enable row level security;
create policy "open" on public.tasks for all using (true) with check (true);
alter publication supabase_realtime add table public.tasks;
insert into public.tasks(date, text, done) values (to_char(current_date, 'YYYY-MM-DD'), 'A', false), (to_char(current_date, 'YYYY-MM-DD'), 'B', true);
SQL

out=$(as_pg "$PSQL -v ON_ERROR_STOP=1 -tA -f supabase/beveiliging.sql" 2>&1) && ok "beveiliging.sql installeert zonder fouten" || bad "beveiliging.sql geeft een fout: $(echo "$out" | grep ERROR | head -1)"
echo "$out" | grep -q '#key=[0-9a-f]\{64\}|2$' && ok "Bestaande taken overgezet, link aangemaakt" || bad "Overzetten klopt niet"
out=$(as_pg "$PSQL -v ON_ERROR_STOP=1 -tA -f supabase/beveiliging.sql" 2>&1) && ok "Script kan veilig opnieuw draaien" || bad "Tweede keer draaien geeft een fout"

ctl=$(as_pg "$PSQL -tA -f supabase/controle.sql" 2>&1)
n_ok=$(echo "$ctl" | grep -c '|OK|')
[ "$n_ok" = 8 ] && ok "controle.sql: 8 van 8 OK" || bad "controle.sql: $n_ok van 8 OK — $(echo "$ctl" | grep 'LET OP' | cut -d'|' -f2 | tr '\n' ';')"

atk=$(as_pg "$PSQL -f tests/security/aanval.sql" 2>&1)
denied=$(echo "$atk" | grep -c 'permission denied')
invalid=$(echo "$atk" | grep -c 'Ongeldige sleutel')
[ "$denied" -ge 8 ] && ok "Buitenstaander kan tabellen en interne functies niet gebruiken ($denied geweigerd)" || bad "Slechts $denied pogingen geweigerd (verwacht 8)"
[ "$invalid" -ge 5 ] && ok "Foute sleutels worden geweigerd ($invalid)" || bad "Foute sleutels niet allemaal geweigerd ($invalid van 5)"
echo "$atk" | grep -q "Mijn taak" && ok "Eigen nieuwe lijst werkt met eigen sleutel" || bad "Nieuwe lijst werkt niet"
echo "$atk" | grep -qE "^ +hack|hack$" && bad "Er kon een taak worden ingevoegd zonder sleutel" || true

as_pg "psql -X -q -c 'drop database if exists $DB'" >/dev/null 2>&1
[ $fail = 0 ] && echo "Alles in orde." || echo "Er zijn problemen gevonden."
exit $fail
