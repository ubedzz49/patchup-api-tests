# Patch Up API tests

Integration tests that drive the running local stack through the same `/api` path the browser uses, plus signed LiveKit webhooks sent straight to meeting-service so a 60-minute sitting can be replayed in a second with chosen join and leave times.

```
./run.sh            # typecheck + all tests, inside the compose network
./seed.sh           # demo experts of every faith and two families (safe to rerun)
```

`run.sh` reads `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` from `~/.patchup/secrets.env`.

What P1 covers:
- expert verification (hidden until approved, documents uploaded and downloadable, reasons required to reject)
- the first three cases free for each expert; a free sitting settles to zero
- a paid case: unused minutes refunded, the 20% fee from the expert's side, the 90/8/2 no-join split, early close, payouts, books that balance to the paisa
- the other party joining from their SMS link without an account; forged links refused
- safety screening on the server, OTP lockout, token checks, internal routes closed, webhook signatures

What P2 (trust and safety) covers: a ban takes effect within seconds, rating cards and low-rating reports, the average on the profile, stopping a sitting for safety, one open report per person, the admin evidence view, a conduct closure with no refund and a transcript by SMS, violation closes kept out of success rates, payout names, recording access rules, and retention that skips cases with open reports.
