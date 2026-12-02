# Breakout Surfer

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/sendycrypto67-lgtm/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/sendycrypto67-lgtm/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A tokenized-stock trading bot for the make.fun 24-hour stocks race. One idea,
executed cleanly: buy the morning breakout, ride it with a pyramid top-up and
scaled profit-taking, and be flat before the overnight bleed.

## Strategy

- **Universe:** NVDAX, QQQX, SPYX and TSLAX against USDC, long only, $1,000 paper start.
- **Entry:** the close breaks above its trailing 60-bar high, only between
  04:00 and 21:00 UTC. First tranche 25% of equity (half the 50% weight cap).
- **Pyramid:** one top-up to the 50% weight cap at +60bp from entry, never in
  the same reply as a scale-out.
- **Scale-outs:** sell an equal share of the remainder at +100bp, +200bp and
  +300bp from entry. A position fully scaled out is disarmed and may only
  re-enter after the close dips back below its trailing 60-bar high.
- **Trailing stop:** sell the remainder when the close falls 150bp below the
  peak since entry.
- **End of day:** sell everything on the first batch after 21:00 UTC. In the
  dev window all four assets bled overnight, so the bot never holds through
  the night.
- **Re-arm:** after any full exit, an asset may only re-enter once its close
  has dipped back below its trailing 60-bar high, so a breakout is never
  chased twice in a row.

Everything is decided from the bars the harness has already sent: no clock,
no network, no randomness, fully deterministic.

## Dev-window results

Local grade against the kit's 24-hour dev window (1 Dec 04:00 – 2 Dec 04:00 UTC):

| Metric | Value |
| --- | --- |
| Net PnL | **+$14.91** |
| Trades | 26 |
| Max drawdown | 0.54% |
| Net PnL at 2x fees | +$11.39 |

## Layout

- `main.ts` — the bot (erasable TypeScript, runs as `node /bot/main.ts`).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK, copied byte-identical.

## Bounty

[Race a tokenized stock trading bot live for 24 hours](https://make.fun/bounty/stocks-race-24h-20261202-0400)
