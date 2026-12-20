# Supabase setup (snabbguide)

## 1) Fyll i `.env.local`

Öppna filen `.env.local` i projektroten och fyll i:

- `VITE_SUPABASE_URL` = din Project URL från Supabase
- `VITE_SUPABASE_ANON_KEY` = din `anon public` API key
- `VITE_GROUP_SLUG` = kan vara `default`

## 2) Kör SQL-schemat i Supabase

1. Öppna ditt projekt i Supabase.
2. Gå till **SQL Editor**.
3. Skapa en ny query.
4. Öppna filen `supabase/schema.sql` i det här projektet.
5. Kopiera allt i den filen och klistra in i SQL Editor.
6. Klicka **Run**.

Om du redan körde en äldre version av `schema.sql` tidigare, kör också:

- `supabase/migration-stats-seasons.sql`

Om du vill importera färdiga tabell-värden för **Träningsligan / Bring-a-friend / sammanfattning**:

- `supabase/migration-legacy-stats-tables.sql` (om tabellerna saknas)
- `supabase/import-legacy-leaderboards.sql`

## 3) Starta om appen

När `.env.local` är uppdaterad:

1. Stoppa dev-servern (`Ctrl + C`)
2. Kör igen:

```bash
npm run dev
```

## 4) Kontrolltest

1. Öppna appen.
2. Lägg till en spelare i **Admin**.
3. Ladda om sidan.
4. Om spelaren finns kvar så är Supabase-kopplingen aktiv.

## Terminsanmälan och betalningar

Kör `supabase/migration-semester-registration.sql` efter grundschemat och
därefter `supabase/migration-semester-player-access.sql`. Spelare väljer sitt
namn under **Träning** för att svara, se sin avgift och rapportera betalning.
Alla som kan öppna sidan kan välja vilket namn som helst i spelarlistan.

Kör även `supabase/migration-kansliet-player-management.sql` för att begränsa
ändringar i spelarlistan till Kansliet. Lägg in en eventuell startlista via
SQL-redigeraren med `supabase/seed-players-from-list.sql`.

Skapa Kansliets konto med lösenord i Supabase Auth och koppla dess användar-ID
till rätt grupp i `public.semester_accounts` med `is_admin = true`. Ange kontots
e-postadress som Edge Function-hemligheten `KANSLIET_EMAIL` och publicera
`supabase/functions/kansliet-login`. Inloggningssidan frågar bara efter
lösenordet. För lokal Vite-utveckling kan `VITE_KANSLIET_EMAIL` anges i
`.env.local` för det lokala testkontot.

Kör sedan `supabase/migration-kansliet-dashboard.sql` för översikten,
terminsarkivet, spelararkivering och betalningshistoriken. Swish stäms av
manuellt i Kansliet. Terminsdelen är dold tills Kansliet väljer **Visa
terminsdelen för spelare**.

Kör därefter `supabase/migration-kansliet-swish.sql`. Swishnumret anges i
Kansliet när avgiften fastställs och sparas för den aktuella terminen.
