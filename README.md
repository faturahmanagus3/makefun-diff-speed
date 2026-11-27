# makefun-diff-speed

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/faturahmanagus3/makefun-diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/faturahmanagus3/makefun-diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: `solve.js` answers every case with make.fun's own patch of the case's two texts, byte for byte the reference's, and `main.ts` is the house driver that runs it over a set. The patch rule is unchanged — the common line prefix and suffix are kept, Myers's greedy search decides the script between them (furthest into the old text wins, a deletion wins a tie, no edge pruning), and the change runs are written as hunks with three kept lines of context. What changed is only how the answer is computed: lines are interned to integer ids once (a line is its text plus whether it carries its newline), the search runs on flat Int32Arrays with no per-step allocation and keeps every level's furthest-reach row so the winning path is read back off the rows with the forward pass's own tie-break, and the search is confined to a band around the final diagonal by a proven upper bound on the edit count — lines occurring exactly once in each text are chained as anchors, the stretches between them are costed exactly or at their delete-all/insert-all price, and any state further from the final diagonal than the edits left in that bound cannot lie on a script of that length, so banded values equal the full search's. On the kit's practice set the four answers are identical to the reference's and the set runs about 2.7× faster end to end (about 4× on the diff itself).

## Run it

```sh
MAKEFUN_INPUT_DIR=<dir holding cases.json> MAKEFUN_OUTPUT_DIR=<dir for answers.json> node main.ts
```

Node 22, standard library only, nothing to install. With no environment set, the driver reads `/input/cases.json` and writes `/output/answers.json`, one answer per case in the cases' order.

---

<sub>Entered on [make.fun](https://make.fun/?ref=dontol&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
