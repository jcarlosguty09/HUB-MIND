# HUB MIND Christmas Games 2026

## Deploy

1. Apply [20261128000100_christmas_games_2026.sql](../supabase/migrations/20261128000100_christmas_games_2026.sql)
   to the existing HUB-MIND Supabase project using the SQL Editor or its established migration pipeline.
2. In the SQL Editor, add each operator using the UUID from **Authentication → Users**. Replace the sample UUID before running this statement.

   ```sql
   insert into public.christmas_games_2026_operators (user_id)
   values ('00000000-0000-0000-0000-000000000000'::uuid)
   on conflict do nothing;
   ```

3. Deploy the reviewed revision through the existing Vercel project. No new environment variables are required.
   Sign in on the same origin with an allowlisted account, then open **/christmas-games** on each organizer device.
   Open **/christmas-games/tv** in a separate browser window on the television. The public view requires no login.
4. Verify that an anonymous browser can read the TV view, an authenticated account outside the allowlist
   cannot access organizer data, and an organizer can register a guest and save a result that appears on TV.
   Use a staging Supabase project for sample results. Public scores can take up to about three seconds to update.

## Run the event

- Register the names guests agree to display. Late registration stays open while a game accepts qualifying play.
- Run each station from its own device. Start a game, then start individual matches or attempts as participants
  arrive. Pausing reserves anyone in the active match or attempt until it is resumed, resolved or canceled.
- Doubles use one pair per guest **per game**. Create pairs manually or draw all currently free, unpaired guests.
  During qualifying you can correct pair members between matches. This updates participation in their prior games.
  You can edit a pair display name at any time.
- Qualifying play has unlimited reentries. The suggested matchup prefers the fewest qualifying matches,
  then guests with fewer completed games. The recommended minimum is three qualifying matches per entrant.
  The top four eligible entrants advance by win percentage, then by more qualifying matches, then by stable entrant ID.
  Pair tournaments need at least eight people to run a full playoff. Qualifying results can be corrected after
  returning to classification, which clears the bracket. To change a semifinal winner after medal results
  have been recorded, reset the medal matches first.
- Basket counts hoops during the on-screen 60-second attempt. Dona con hilo times the hands-only release
  onto a plate. Eating is optional and takes place after timing and after the string has been fully removed.
- Finish each game to close it. Event closure requires every participant to have completed at least three
  distinct games. Resolve participation deficits while at least one eligible station is still open.
- Only the displayed result names, rankings and podiums appear on the anonymous board. For multi-device operation,
  use devices with automatic time enabled so in-progress clocks agree.

## Verify locally

Run `node tests/christmas-games.test.mjs` with Node 22 or newer. Use the Vercel preview to verify the
production route handling and real Supabase RLS with an allowlisted account, an unrelated authenticated account,
and an anonymous browser.
