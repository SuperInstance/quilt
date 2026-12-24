# The agents' desk

Quilt keeping track of work on quilt. Four things, each small enough to read in
one sitting.

| File | Ask it |
|---|---|
| `board.sheet.yaml` | What is open? What can I start? What waits for the owner? |
| `rocks.sheet.yaml` | What has already bitten someone here? What was tried and failed? |
| `logbook.jsonl` | Who did what, with what evidence, and what did they leave? |
| `growth.sheet.yaml` | Does the engine still slow down only in step with the size of a sheet? |

`npm run test:agents` checks that the sheets work, that every task is on the
list, and that the logbook has not been altered.

## The board

```bash
npx quilt get agents/board.sheet.yaml next
npx quilt get agents/board.sheet.yaml open.agents     # can start now
npx quilt get agents/board.sheet.yaml open.owner      # needs a person's yes
npx quilt get agents/board.sheet.yaml blocked         # and by what
npx quilt get agents/board.sheet.yaml task.cloudflare
```

A task is a value cell. To add one, copy a neighbour, give it an `id` equal to
the end of the cell's name, and add the cell to `tasks`. The rest is worked out.

| Field | |
|---|---|
| `what`, `why` | one sentence each |
| `who` | `agent`, or `owner` for a decision, a merge or a release |
| `needs` | ids of tasks that come first |
| `state` | `open` or `done` |
| `proof` | what to run, or look at, and what it shows when the task is done |
| `checked` | the day someone last saw that this is still so |

When you finish a task, set `state: done` and leave it there. The next agent
learns more from a finished task than from a missing one. `quilt set` tries a
value out and saves nothing: edit the file.

## The rocks

A rock is something that looks like open water. Put one in when you lost time, or
when a good idea turned out badly: a failed attempt, written down, is a chart for
whoever comes next. Say how you know (`seen`), so it can be taken off again.

## The logbook

```bash
node agents/logbook.mjs tail 3
node agents/logbook.mjs verify
node agents/logbook.mjs add --who "your name" --did "One sentence." \
  --evidence "npm test: 640 passed" --left "What you did not get to."
```

`--evidence` can be given more than once. Each line carries the hash of the one
before, worked out with quilt's own canonical JSON, so a changed or missing line
shows. That catches accidents and quiet edits. It does not prove an entry is
true, and somebody who rewrites every line after it can rewrite history, so read
the evidence. If two branches both add an entry, keep the one that merged first
and `add` yours again.

## Checking your own change to the engine

**Is it still in step with size?** Work that grows with the square of a sheet
looks fine in a demo of twenty cells.

```bash
node agents/growth.mjs
```

It times the engine at one size and at double, and pushes the readings into
`growth.sheet.yaml`, where formulas give the verdict. Near 2 is right. Near 4
means that something is being compared with everything. It is a measurement on a
busy machine, so it is not part of `npm test`; run it again before you believe a
surprise.

**Does it still give the same answers?** Keep a build from before your change and
run the two side by side on random sheets.

```bash
rm -rf node_modules/.before && cp -r packages/core/dist node_modules/.before   # before you start
npm run build                                                                  # after your change
node agents/compare-engines.mjs node_modules/.before
```

(In `node_modules` it is out of git's sight, and finds the packages it needs.)
It prints the first sheet that disagrees, with the steps and the seed. A change
of behaviour that you meant will show too. That is the list for your changelog.
To look past it for one you did not mean, teach `randomSheet` to leave that case
out, as `--plain` does, and run it again.
