# Sharpest 6h Sprint Trader

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/c/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Auuuaa/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe-entry/rank.svg)](https://make.fun/c/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Auuuaa/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe-entry/reward.svg)](https://make.fun/c/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Paper-trading bot for the pump.fun 6-hour replay sprint. It snipes
brand-new bonding curves only after a small crowd arrives (at most 28
slots old, at least 7 trades from 3-7 distinct non-creator buyers,
0.8-35 SOL real reserve, creator neither dumped nor over-loaded),
stakes at most 0.18 SOL per coin, and exits fast: +14% take profit,
-13% stop, 55-slot time stop, or instantly on a creator dump. A pacing
probe keeps distinct coins traded on a linear path toward 90 over the
window with tiny 0.015 SOL round trips, every buy clears the 0.01 SOL
guardrail floor, new entries halt if marked equity falls under 6 SOL,
and everything flattens in the final 5% of the window. Fully
deterministic: no clock, no randomness, insertion-order iteration only.

make.fun referral: j8zsssgk
