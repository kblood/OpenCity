#!/bin/sh
# usage: a7g-bench.sh <first rep> <last rep>
cd /c/Devstuff/GameDev/temp/oc-a7g
export OPENCITY_SMOKE_GPU=1
for r in $(seq $1 $2); do
  for tier in HIGH MEDIUM; do
    for build in ${BUILDS:-control cand10}; do
      for scenario in b7 long; do
        node scripts/a7g-hitch.mjs --build=test-results/a7g/dist-$build --out=test-results/a7g/bench/$build-$scenario \
          --scenario=$scenario --tiers=$tier --label=r$r- --shots 2>&1 | grep -E "^r$r-" | sed "s/^/$build /"
      done
    done
  done
done
