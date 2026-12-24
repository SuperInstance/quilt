# For agents

You are picking up work that others put down. This page gets you moving in five
minutes. What is open, what bites and what was done are kept in quilt sheets, so
you can ask them questions as well as read them.

```bash
npm ci && npm run build
npm test                                              # everything
npx quilt get agents/board.sheet.yaml next            # what to do now
npx quilt inspect agents/rocks.sheet.yaml             # what bites
node agents/logbook.mjs tail                          # what was done last
```

Over MCP: `npx quilt serve agents/board.sheet.yaml --mcp`.

## The loop

1. **Ask the board** for `next`. Each task says why it matters, what it waits
   for, and a `proof`: something to run that shows it is done.
2. **Check it is still true.** A task was written on the day in `checked`. Run
   the proof first. If it already passes, close the task and take another.
3. **Look at the rocks** for the part you are about to touch.
4. **Do it**, with a test that fails without your change.
5. **Leave it better marked.** Update the task. Add a rock for anything that
   cost you time, above all things that did *not* work. Sign the logbook.

[agents/README.md](agents/README.md) has the details.

## Where things are

| Path | What |
|---|---|
| `packages/core/src/engine.ts` | the reactive engine: load, get, set, propagate |
| `packages/core/src/expression.ts` | the formula language, and finding cell ids in text |
| `packages/core/src/cells/` | one file for each kind of cell |
| `packages/core/src/canonical.ts` | canonical JSON; its hashes match the other languages |
| `packages/cli`, `mcp`, `sdk`, `tui` | what people run and connect to |
| `examples/` | sheets that a test drives |
| `docs/formulas.md` | exactly what a formula may say |

## House rules

- Never make a test pass by weakening it. If it was wrong, say so in the commit.
- Say what you measured and on what. Say what you did not check.
- Program cells are JavaScript with your permissions. Read a sheet from a
  stranger before you run it.
- Nothing secret goes in here, in a sheet or in the logbook. Report a security
  problem the way [SECURITY.md](SECURITY.md) says.
- Merging, publishing and deploying are the owner's to approve.
