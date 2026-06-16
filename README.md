# RTK Dashboard

Local dashboard for RTK token savings.

## Run

```bash
npm start
```

Then open:

```text
http://localhost:5178
```

Use a different port when needed:

```bash
PORT=5180 npm start
```

## What It Shows

- Overview KPI cards for tracked commands, input tokens, output tokens, saved tokens, save rate, processing time, and estimated cost saved.
- Daily saved-token chart.
- Savings by RTK strategy and command category.
- Commands table grouped by command family.
- Compression preview based on real command rows and token counts.
- Discover tab for low-savings commands, high-volume commands, raw proxy usage, and RTK hook parse failures.
- Recent command feed from RTK `history.db`.

## Data Source

The dashboard calls the local RTK CLI and reads the local RTK SQLite database:

```bash
rtk gain --all --format json
rtk gain --history
```

Default database paths:

```text
~/Library/Application Support/rtk/history.db
~/.local/share/rtk/history.db
```

Override the DB path:

```bash
RTK_DB_PATH=/path/to/history.db npm start
```

## Notes

RTK `history.db` stores command metadata and token counts, not the full raw output body. The Preview tab shows a command-level before/after explanation and real token deltas, but it cannot reconstruct the exact stripped output unless RTK starts storing output samples.

If the dashboard shows no data, run a few commands through RTK first:

```bash
rtk ls -la
rtk find . -maxdepth 2 -type f
rtk git status --short
```
