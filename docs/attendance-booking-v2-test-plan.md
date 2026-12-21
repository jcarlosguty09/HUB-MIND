# Attendance & Booking Integration v2 — staging gate

The read-only preflight, owner-run rollback tests and production post-install verification passed on Dec 20, 2026. Frontend/device smoke testing remains pending. No automatic historical backfill or historical credit reconciliation. The prior one-per-day ZK index remains unchanged; confirmed manual/class/session rows have null device ID if created from scratch.

## Deployment order
1. Run `supabase/audits/20261220_attendance_booking_preflight_READ_ONLY.sql` on the current project. Check function definitions against the 9 Dec snapshot, regular class duplicates (must be zero), check-in RLS, and class schedule mapping.
2. Production preflight found one historical duplicate HYROX identity with no ledger movements. Owner reported the targeted archive/cleanup returned zero duplicate groups. The live generic INSERT policy grants public access and table INSERT is granted to anon/authenticated. Confirm the actual ZK ingestion principal before tightening that policy; do not inadvertently disable the reader. The draft revokes direct DELETE from anon/authenticated because the app uses the refund-aware RPC.
3. Optional structural dry run: execute the entire `supabase/audits/20261220_attendance_booking_dry_run_ROLLBACK.sql` at a quiet time. Owner reported successful DDL validation and complete rollback (all validation flags true). This test briefly acquires schema locks and is not an end-to-end attendance test. Regenerate if the migration files change. In an isolated Supabase test environment with representative RLS and membership fixtures, run the foundation then engine migration. Check any duplicate/invalid links before retrying. Both migrations are transactional.
4. Optional functional rollback test: use `supabase/audits/20261220_attendance_booking_functional_ROLLBACK.sql` with the explicitly designated test account UUID (not committed). It requires a class-pack balance of at least two and a recent day without check-ins, guards against unreviewed fixture-table triggers, and tests regular classes, Strength Lab, Open Box, replays, refunds, cancellations and no-show. Owner reported the exact deliberate `ATTENDANCE_FUNCTIONAL_OK_ROLLBACK` marker on Dec 20, confirming all test assertions passed and the test transaction aborted. It runs SQL RPC logic with simulated staff claims, not a real PostgREST device session. Test the PR preview with a test athlete and the staging Supabase connection. Do not merge a frontend requiring new RPCs until production migrations have been verified.
5. Owner confirmed Open Box: each attended session consumes one class-pack credit, just like Strength Lab. Weekly frequency and unlimited plans keep existing behavior; exhausted/no active membership is a visible warning, not a negative balance.
6. Apply the guarded, single-statement production installer after a backup, at a quiet time, and with explicit approval. It checks the original function hashes, class duplicates, and absence of prior attended bookings, then executes the exact tested foundation and engine statements and verifies the expected objects and grants. Owner ran the production installer and verified all five controls true: motor_v2_activo, proteccion_biometrica, proteccion_por_clase, proteccion_por_reserva and devolucion_por_rpc. The live database is verified for the frontend merge. Repeat smoke tests. Never remove the biometric daily index to resolve a failure.

## Acceptance cases

| Case | Expected |
| --- | --- |
| Member with class pack balance 4 scans twice / manual + scan | One pending arrival, balance 4 |
| Confirm regular class from Check-ins | One attendance, balance 3 |
| Confirm a second different class using Añadir otra clase | Two class check-ins, balance 2 |
| Retry same class / concurrent confirmations | One check-in for that class, no second debit |
| Book Strength Lab | Confirmed booking only; balance unchanged |
| Confirm Strength Lab attendance after start | Booking attended, one linked check-in, balance decreases by 1 |
| Attend Open Box | One distinct session check-in, one class-pack debit |
| Confirm second Strength Lab slot on same day | Different session/check-in; one more debit if available |
| Scan then confirm reservation, or confirm then scan | Same attendance/arrival reused; no duplicate debit |
| Existing ordinary class mapped exactly to same booked slot | Existing check-in reused; no extra debit |
| Cancel booking or mark No-show | No new check-in, no debit |
| Guest attends | Linked attendance; no member credit debit |
| Unlimited / weekly frequency | Record attendance, no package ledger debit |
| Empty class pack / no active membership | Staff sees warning; no negative balance |
| Admin deletes booked attendance | Refund exactly once if debited; booking reopens confirmed; audit entry |
| Direct DELETE via authenticated or anon table REST | Denied; staff must use delete_checkin_v23 RPC |
| Coach sees active injury on roster before marking attended | Same Athlete360 injury record and permissions |
| Report and CSV, Athlete360 | Confirmed classes counted once per session, unique days remain distinct; pending scans excluded from attendance reports |
| Cross-organization or nonstaff confirmation | Denied |
| Legacy attendance history already charged | Remains unchanged; no bulk backfill |

## Limitations
Historic bookings already marked attended are not retroactively charged or linked. They are identified in the roster; reconcile separately only with explicit approval. External guest identities are not matched by name. Walk-in members without a booking can use regular-class attendance; assigning a walk-in to a reserved Strength Lab session requires a booking first. The previous weekly-frequency consumption policy is preserved (no new weekly quota enforcement). Device writer compatibility requires testing the actual ZK integration and RLS, not just the frontend.
