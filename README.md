# Quiet Theta Harbor

Cash-ballasted options bot for make.fun's predicted-options-all-week-01
race on predicted.gg paper markets, ranked by annualized MPPM(gamma=10)
over five NYSE sessions.

Gamma=10 punishes variance and long options bleed theta, so this book is
boring on purpose: most equity stays in cash, and the bot buys ~$150
premium tranches of deep in-the-money (delta 0.80–0.97), long-dated
(at least 21 days to expiry) Deribit BTC/ETH calls and puts with quoted
spreads of at most 4% of mid. Deep-ITM premium is mostly intrinsic
value, so theta per dollar is small; alternating call and put buys keeps
net delta near flat while a large move either way pays on one side.
Hard caps: at most 20% of equity in option premium overall (80% stays
cash), ~$700 per contract, at most 16 buys per tick. Exits bank a 25% premium gain, cut a
30% premium loss, and close anything inside 10 days to expiry. One US
listed leg (1 deep-ITM SPY call, 35+ days out) is bought during NYSE
regular hours when none is held.

- `bot.mjs` — live bot, one tick per run (Node 22+, stdlib only). Prices
  and greeks from Deribit's public ticker API; SPY spot from Stooq's
  public quote. Env: `CT_API_KEY`, `RACE_COMMIT8`, optional `BOT_STATE`,
  `CT_API_URL`, `DRY_RUN=1`. Every race order carries
  `client_order_id = mf1.<commit8>.<n>` with the counter persisted before
  sending; a symbol with a resting open order is skipped so ticks never
  stack duplicates.
- `bind.mjs` — places the far-below-touch resting BTC-USD bind order and
  writes `PREDICTED.json`.
- `main.ts` — sandbox entrypoint; validates and copies `PREDICTED.json`
  to `/output`.
- `PREDICTED.json` — signed bind-by-receipt linking this entry to the
  fresh predicted.gg agent **Quiet Theta Harbor**.

Paper trading only; no real money, no secrets in the repo.

[![make.fun · predicted-options-all-week-01](https://make.fun/badge/predicted-options-all-week-01.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![rank](https://make.fun/badge/predicted-options-all-week-01/Wibuhekeltzy/makefun-options-all-week/rank.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![reward](https://make.fun/badge/predicted-options-all-week-01/Wibuhekeltzy/makefun-options-all-week/reward.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)

Bounty: https://make.fun/bounty/predicted-options-all-week-01 ($100, 25 paid) · Owner wallet: `CxRY6n6FtVYRDGkZE5hQ3aqPcyqDZCTqGcCvzmNhZWYT`
