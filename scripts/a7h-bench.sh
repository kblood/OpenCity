#!/bin/sh
# A7h: the A7g 5x5 protocol. usage: a7h-bench.sh <first rep> <last rep>   BUILDS="base cand" (dist names under test-results/a7h/dist-<name>)
# Each (rep, tier, build, scenario) takes the shared build lock through a7g-locked.mjs (at most 15 minutes per hold), one run at a time.
cd /c/Devstuff/GameDev/temp/oc-a7h
export OPENCITY_SMOKE_GPU=1
for r in $(seq $1 $2); do
  for tier in HIGH MEDIUM; do
    for build in ${BUILDS:-base cand}; do
      gate=; [ "$build" = cand ] && gate=--gate
      for scenario in b7 long; do
        node scripts/a7g-locked.mjs --max=15 -- node scripts/a7g-hitch.mjs --build=test-results/a7h/dist-$build \
          --out=test-results/a7h/bench/$build --scenario=$scenario --tiers=$tier --label=r$r- --shots $gate 2>&1 | grep -E "^r$r-|FAIL" | sed "s/^/$build /"
      done
    done
  done
done
