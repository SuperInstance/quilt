# Formulas: what you can say in a cell

A formula is one JavaScript expression. You write it the way you would write
it in JavaScript, other cells are variables by name, and you get the answer
JavaScript would give:

```yaml
cells:
  - id: tank.liters
    kind: value
    value: 120
  - id: burn.rate
    kind: value
    value: 18
  - id: hours.left
    kind: formula
    expr: "tank.liters / burn.rate"
  - id: status
    kind: formula
    expr: '`${hours.left.toFixed(1)} h, ${hours.left < 2 ? "head home" : "keep fishing"}`'
```

`status` is `6.7 h, keep fishing`.

It is a part of JavaScript, not all of it. The engine reads the expression and
works it out itself. No text is turned into code, so formulas also run where
that is not allowed, such as Cloudflare Workers. And a formula reaches the
cells, the caller and what is on this page. Nothing else.

Router rules (`when`) and listener conditions (`condition`) speak the same
language. They see `caller`, but no cells and none of the four short helpers.
A router rule that names a cell gets a warning when the sheet is loaded.

This is newer than npm 0.3.3, where formulas are compiled to JavaScript.

## What is in it

| | |
|---|---|
| Values | numbers, texts, templates, `true`, `false`, `null`, `undefined`, lists `[…]`, objects `{…}`, regular expressions |
| Arithmetic | `+ - * / % **`, `& \| ^ ~ << >> >>>` |
| Comparing | `== != === !== < > <= >=`, `in`, `instanceof`, `typeof` |
| Choosing | `a ? b : c`, `&& \|\| ??`, `!` |
| Reaching in | `a.b`, `a[b]`, `a?.b`, `a?.[b]`, `f?.(x)` |
| Functions | `x => x * 2`, `(a, b = 1, ...rest) => …`, `([k, v]) => …`, `({ name }) => …` |
| Spreading | `[...a]`, `{ ...a }`, `f(...a)` |
| The caller | `caller.row`, `caller.column`, `caller.identity`, `caller.metadata` |
| Short helpers | `abs`, `min`, `max`, `clamp(x, low, high)` |

**Globals.** `Math`, `JSON`, `Number`, `String`, `Boolean`, `parseInt`,
`parseFloat`, `isNaN`, `isFinite`, `NaN`, `Infinity`, the four `encodeURI`
and `decodeURI` functions; `Date` with `now`, `parse`, `UTC`; `Array` with
`from`, `of`, `isArray`; `Object` with `keys`, `values`, `entries`,
`fromEntries`; and `new Date`, `new Set`, `new Map`, `new Array`.

**Methods of a list.** `map filter reduce reduceRight find findIndex findLast
findLastIndex some every forEach includes indexOf lastIndexOf slice concat
join flat flatMap sort toSorted reverse toReversed with toSpliced at fill keys
values entries`

**Methods of a text.** `at charAt charCodeAt codePointAt slice substring
substr toLowerCase toUpperCase trim trimStart trimEnd padStart padEnd repeat
concat includes indexOf lastIndexOf startsWith endsWith split replace
replaceAll match matchAll search normalize localeCompare`

**The rest.** `toFixed toPrecision toExponential toString toLocaleString` on
numbers; every `get…` and `to…` method of a date; `test` and `exec` on a
regular expression; `has get size keys values entries forEach` on sets and
maps.

`sort`, `reverse` and `fill` change the list they are called on, as in
JavaScript, and that list may be another cell's. Write `[...scores].sort()`.

## What is not

No assignment, no statements, no arrow functions with a `{ }` body, no
`function`, `class`, `this` or `async`, no other names or methods, and no
members of a class of your own beyond its plain data. The ids of cells come
first: an arrow parameter or an object key cannot have the name of a cell
(quote the key).

A formula also has to end. It gets ten million steps of work, texts of up to
16 million characters, and functions 400 deep. A regular expression cannot
repeat a part that itself varies, like `(\w+ )*`, and one with several repeats
is refused on a long text, because the time it takes can explode.

A formula does not run programs, routers, api calls or AI cells. It uses the
last answer they gave to the caller who asks for the formula, and follows when
they give a new one. An answer to somebody else is never used. Before there is
one, the formula is an error that says so, and so is a formula built on it,
unless it says what to use instead: `forecast ?? "not asked yet"`. What a
listener had a program do was asked by nobody in particular, like a call without
a context, so a formula asked without a context sees it.

A formula can look at `cells`, the whole sheet by id. No single change can mark
such a formula stale, so it is worked out again each time you ask.

When a formula asks for something it cannot have, the cell is an error that
names the thing. You never get a quietly different answer:

```
a formula cannot use an arrow function with a `{ }` body. If you trust this
sheet, the engine option { formulas: 'javascript' } runs its formulas as JavaScript
```

A router with such a rule is an error too. A listener with such a condition
does not fire, and prints a warning.

## When you want all of JavaScript

Two ways, and both mean that you trust whoever wrote the sheet:

- **A `program` cell.** Program cells are JavaScript. They run in your process
  with everything it can do: files, network, environment. There is no sandbox
  around them, and the evaluator on this page does not change that.
- **The engine option.** `new QuiltEngine('my-sheet', { formulas: 'javascript' })`
  compiles formulas and conditions to JavaScript, with the same permissions as
  a program cell. On the command line it is `--formulas=javascript`. The one who
  runs the sheet decides this; a sheet cannot ask for it.

So read a sheet from a stranger before you load it, whatever its formulas do:
its `program`, `api`, `io` and `ai` cells act for you.

## How we know

We looked at what formulas really use: 808 different expressions in the
examples, tests, docs and pages of quilt, quilt-live and quilt-cloudflare. All
but two are in the language. The two are in quilt-live, which has its own
engine, and use a `{ }` body.

`packages/core/test/expression.test.ts` works out a table of expressions and
20,000 random ones twice, once here and once as JavaScript, and compares the
answers. For a longer run:

```bash
cd packages/core && FORMULA_SEED=7 FORMULA_FUZZ=1000000 npx vitest run test/expression.test.ts
```

A formula is read once and kept, so asking again is quick. JavaScript itself is
faster at long lists. If a formula walks over many thousands of items every
second, make it a program.
