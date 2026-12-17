# Dip Ladder — Pump.fun 6H Paper Sprint (Dec 15)

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Richkys1/pump-paper-sprint-dec15/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Richkys1/pump-paper-sprint-dec15/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

Entry for the make.fun bounty **"Pump.fun 6H Paper Sprint (Dec 15): Free Entry, Top 10 Paid"**:
https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815
(referral code `xmc7n7gx` if you're signing up to build your own).

Paper money only — 10 SOL of replay capital, no real funds anywhere near this bot.

## What it does

Most fresh pump.fun coins die, so this bot never chases a launch and never buys
strength. It waits for a coin that has already proved people want it — ran at
least 3x its launch price, built a real SOL reserve of 12+ SOL, gathered 25+
distinct buyers — then sold off 15–45% from its peak, and is now reclaiming a
little of that drop. That first reclaim is the entry: not the falling knife
itself, the moment buyers show up again.

Sizing is a ladder. First tranche 0.20 SOL (0.28 on an especially strong
reclaim). If the coin dips another ~6% below the last entry and reclaims
again, it adds 0.32 SOL; a third rung adds 0.48 SOL. Scaling in harder as the
dip deepens pulls the average entry down, so the bounce needed to get paid
keeps shrinking — but every add needs fresh evidence of buying, never just a
lower price. Hard cap 1.0 SOL per coin, five positions at most, and the
per-reply size cap (1% of the curve's real reserve) is respected with a
safety margin.

Exits are unsentimental: bank half at +22%, trail the rest by 9%, cut at
−10%, and recycle the slot if a trade has done nothing for about six minutes.
A coin that already gave a round trip is never re-entered — churning the same
curve is how fees eat a sprint. Small 0.02 SOL filler dips run alongside once
the window is underway so the 20-coin round-trip guardrail is met even if
quality dips are scarce; they never take the last slots from a real entry.

## Running it

The grader runs `node main.ts` (Node 22.18+). The bot is a pure function of
the batches the harness sends — no clock, no randomness, no network, no
files — so the two graded executions produce byte-identical action logs. The
SDK shim in `vendor/makefun-bot.ts` is the kit's own, vendored unchanged.

## Dev-window check

Graded locally against the kit's published dev window with
`makefun grade-local --driver process`: net PnL, fills, drawdown and
guardrail status are reported with the submission. The dev window is a
24-hour sample; the final is a fresh 6 hours, so the parameters were picked
from a broad region that replayed profitably rather than a single best point.

## License

MIT — see [LICENSE](LICENSE).
