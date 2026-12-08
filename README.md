# Pump.fun 6H Paper Bot Sprint — Early-Momentum Sniper

[![make.fun competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![make.fun rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/izuen/pump-fun-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![make.fun reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/izuen/pump-fun-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A make.fun entry for the **Pump.fun 6H Paper Bot Sprint** bounty — a
deterministic paper-trading bot on the `pumpfun-replay` template, scored by
net PnL over a live 6-hour pump.fun replay. Paper money only; no real funds
are traded.

## Strategy

Most pump.fun coins die within minutes, but the ones that catch a bid early
keep running. The bot watches every new curve and only buys when the first
few trades show real buy pressure:

- price already **+10%** off the create price,
- at least **4 buys** out of the first 5 trades,
- inside the first **~900 slots**, with at least 0.05 SOL of buys seen.

Exits, all measured against the actual fill price of the buy:

- take-profit at **+40%**, stop-loss at **−25%**,
- trailing stop once the trade is +20% (sells on a 12% pullback from peak),
- time exits: after ~13 min sell if slightly green, after ~26 min exit no
  matter what — so position slots keep turning over and the 20-coin
  round-trip guardrail is met.

One round trip per mint, at most 5 open positions, buys capped by the
harness's 1%-of-real-reserve rule. Fully deterministic: no clock, no
environment, no randomness — every decision is a pure function of the hello
message and the batches the harness delivers.

## Files

- `main.ts` — the entrypoint (Node 22+, TypeScript, zero dependencies).
- `vendor/makefun-bot.ts` — the kit's `agent-fun/replay/v2` bot shim, copied
  unchanged from the competition kit.

## License

MIT. See [LICENSE](LICENSE).
