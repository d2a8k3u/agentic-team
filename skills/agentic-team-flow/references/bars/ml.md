# ML bar

## Build
- Reproducible from the recorded config, dataset hash and seed.
- A simple baseline first; a model that does not beat it is not done.
- Splits checked for leakage: by time, by group, by duplicate.
- The evaluation report gives metrics with confidence intervals, failure examples and per-slice results where slices matter.
- Inference cost and latency are measured, not estimated.
- Long runs are allowed in the background: harness-tracked, one at a time, finished or killed before you report.
- Experiment code or statistics: load a skill for it, such as `experiment-code` or `data-analysis`, when your session lists one.

## Review
- Result without config, dataset hash or seed.
- No baseline, or a gain inside the confidence interval.
- Leakage across a split; metric only on the aggregate.
- Cost or latency estimated, not measured.
