# TaskForce

Dagelijkse takenlijst (PWA), gesynchroniseerd via Supabase.

## Gebruik
- **Tik op een taak** om af te vinken. **⋯ of lang drukken** opent het menu: tekst wijzigen, naar vandaag/morgen/andere dag, verwijderen.
- **Veeg naar links** om te verwijderen. Na elke verwijdering kun je 5 seconden **ongedaan maken**.
- Onafgemaakte taken van eerdere dagen staan bovenaan bij **Vandaag**, met "Van gisteren".
- **Tik op de datum** om naar een dag te springen; **veeg over de weekbalk** voor een andere week.
- Werkt **offline**: wijzigingen wachten en gaan vanzelf mee zodra er weer verbinding is.
- Volgt de **donkere modus** van je toestel.

## Beveiliging
- Elke lijst heeft een geheime sleutel van 64 tekens; die zit in de deel-link (`#key=…`) en wordt op het toestel bewaard.
  In de database staat alleen een hash van de sleutel.
- De app kan de tabellen niet rechtstreeks lezen of schrijven. Alles loopt via de `tf_`-functies in
  `supabase/beveiliging.sql`, en die controleren bij elke aanroep de sleutel.
- De publieke Supabase-sleutel in `app.js` geeft op zichzelf geen toegang tot taken.
- Met "Nieuwe link maken" vervalt de oude link op alle toestellen.

## Instellen
Al eerder `beveiliging.sql` gedraaid? Draai dan alleen `supabase/uitbreiding.sql` (je link blijft werken).

Supabase → SQL Editor → plak `supabase/beveiliging.sql` → Run. Onderaan staat de link naar je lijst
(met je bestaande taken). Opnieuw uitvoeren geeft een nieuwe link; de oude werkt dan niet meer.

## Wekelijkse veiligheidscheck
- **Live:** `.github/workflows/security.yml` draait elk uur `scripts/security-check.mjs`. Die test de echte database
  van buitenaf met alleen de openbare sleutel (geen tabellen leesbaar, alleen de 6 app-functies, foute sleutels geweigerd).
  Bij een probleem faalt de workflow en mailt GitHub je. Handmatig: Actions → Veiligheidscheck → Run workflow.
- **Lokaal:** `bash tests/security/run.sh` installeert `supabase/beveiliging.sql` op een lokale kopie en probeert in te breken.
