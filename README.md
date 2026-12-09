# TaskForce

Dagelijkse takenlijst (PWA), gesynchroniseerd via Supabase.

## Beveiliging
- Elke lijst heeft een geheime sleutel van 64 tekens; die zit in de deel-link (`#key=…`) en wordt op het toestel bewaard.
  In de database staat alleen een hash van de sleutel.
- De app kan de tabellen niet rechtstreeks lezen of schrijven. Alles loopt via de `tf_`-functies in
  `supabase/beveiliging.sql`, en die controleren bij elke aanroep de sleutel.
- De publieke Supabase-sleutel in `app.js` geeft op zichzelf geen toegang tot taken.
- Met "Nieuwe link maken" vervalt de oude link op alle toestellen.

## Instellen
Supabase → SQL Editor → plak `supabase/beveiliging.sql` → Run. Onderaan staat de link naar je lijst
(met je bestaande taken). Opnieuw uitvoeren geeft een nieuwe link; de oude werkt dan niet meer.

## Wekelijkse veiligheidscheck
- **Live:** `.github/workflows/security.yml` draait elke maandag `scripts/security-check.mjs`. Die test de echte database
  van buitenaf met alleen de openbare sleutel (geen tabellen leesbaar, alleen de 6 app-functies, foute sleutels geweigerd).
  Bij een probleem faalt de workflow en mailt GitHub je. Handmatig: Actions → Veiligheidscheck → Run workflow.
- **Lokaal:** `bash tests/security/run.sh` installeert `supabase/beveiliging.sql` op een lokale kopie en probeert in te breken.
