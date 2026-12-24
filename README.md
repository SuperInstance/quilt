# ⬢ Quilt

> **The reactive, typed, cellular runtime.** A spreadsheet that thinks. A database that reacts. A control plane that's a single file. One ecosystem, 37 linked repos listed below.

<p align="center">
  <img src="assets/hero.png" alt="Quilt: the reactive cellular runtime" width="900">
</p>

<p align="center">
  <a href="#-the-point">The point</a> •
  <a href="#-getting-started">Get started</a> •
  <a href="#-the-philosophy">Philosophy</a> •
  <a href="#-the-architecture">Architecture</a> •
  <a href="#-concrete-proof">Concrete proof</a> •
  <a href="#-one-hash-many-languages">One hash</a> •
  <a href="#-the-repos">The repos</a> •
  <a href="#-why-you-should-care">Why care</a>
</p>

[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@superinstance/quilt-core.svg?color=orange)](https://www.npmjs.com/package/@superinstance/quilt-core)
[![ci](https://github.com/SuperInstance/quilt/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/SuperInstance/quilt/actions/workflows/ci.yml)
[![node](https://img.shields.io/badge/node-%3E%3D22-green.svg)](./packages/core/package.json)
[![repos](https://img.shields.io/badge/repos-37-blue.svg)](#-the-repos)
[![platform](https://img.shields.io/badge/platform-cloud%20%7C%20workstation%20%7C%20esp32-blue.svg)](#-the-repos)
[![discussions](https://img.shields.io/badge/discussions-welcome-brightgreen.svg)](https://github.com/SuperInstance/quilt/discussions)

---

## ✦ The point

You're building software. Some of it is a web app, some is an embedded sensor, some is a data pipeline, some is an LLM agent, some is a control plane for a fleet of edge devices. Each one has a different framework, a different language, a different deployment story. Each one breaks in different ways. Each one has a different way of testing, observing, and evolving.

Quilt is one model that fits all of them. A **cell** is a value, a formula, a listener, an API call, an AI call, a sensor, a router, a program, or an I/O port. A **sheet** is a JSON document of cells with dependencies. An **engine** evaluates the sheet reactively — when a cell changes, every cell that depends on it is recomputed. The same model runs in the browser, on a server, on a Cloudflare Worker, on a Raspberry Pi, on a Jetson, on an ESP32.

If you've ever wished your entire software system could be a single reactive spreadsheet, Quilt is for you.

## ✦ Getting started

**In Node:**

```bash
npm install @superinstance/quilt-core
```

This installs the latest published release. The repository can be ahead of
it; anything below that is not on npm yet says so. Node >= 22.

```ts
import { QuiltEngine, parseSheet } from '@superinstance/quilt-core';

const engine = new QuiltEngine('hello');
engine.loadSheet(parseSheet(`
id: hello
cells:
  - id: greeting
    kind: value
    value: "Hello, "
  - id: name
    kind: value
    value: "world"
  - id: message
    kind: formula
    expr: "greeting + name"
`));

const result = await engine.get('message');
console.log(result.data);   // "Hello, world"
console.log(result.status); // "ready"

await engine.set('name', 'Quilt');
console.log((await engine.get('message')).data); // "Hello, Quilt"
```

`get()` is async and returns a **CellValue** — `{ data, status, … }` —
never the raw value. The full walkthrough lives in the
[quick start guide](./docs/guide/quick-start.md) — that is the one
canonical on-ramp. What a formula can say is on
[one page](./docs/formulas.md).

**In a browser (no install):**

```html
<script type="module">
  import { QuiltEngine } from 'https://cdn.jsdelivr.net/npm/@superinstance/quilt-core@0.3.3/+esm';
  // ...
</script>
```

(Pin the version that exists. There is no 0.6.0. And keep the `/+esm`: the
plain `dist/index.js` imports `yaml` by name, which a browser cannot find.)

[Or try the live playground →](https://superinstance.dev/playground.html)

**From this repository**, for the command line, the terminal UI and the MCP
server, which are not on npm yet:

```bash
git clone https://github.com/SuperInstance/quilt.git && cd quilt
npm ci && npm run build
npx quilt run examples/boat-autopilot/sheet.yaml
npm test
```

`npm test` runs four suites: `core` with Vitest; `sdk`, `tui` and the agents'
desk with Node's own test runner. Each prints its own count.

**If you are an agent**, or work with one, start at [AGENTS.md](./AGENTS.md). Open
work, known traps and a signed logbook are kept there, in quilt sheets.

**On other tiers:** the Cloudflare runtime lives in
[quilt-cloudflare](https://github.com/SuperInstance/quilt-cloudflare);
see [quilt-codespace](https://github.com/SuperInstance/quilt-codespace),
[quilt-jetson](https://github.com/SuperInstance/quilt-jetson), and
[quilt-esp32](https://github.com/SuperInstance/quilt-esp32) for
Codespaces, Jetson, and ESP32.

## ✦ The philosophy

Most software is built in layers. A presentation layer. A business logic layer. A data layer. An infrastructure layer. Each layer speaks a different language, uses a different framework, and breaks in a different way. The result is complexity that compounds with every line of code.

Quilt proposes a different model. **Everything is a cell.** A user input is a cell. A computed value is a cell. An API call is a cell. A database record is a cell. A webhook is a cell. A LLM call is a cell. A sensor reading is a cell. A scheduled task is a cell. They're all just nodes in a reactive graph.

The implication: your entire system is a JSON document. The cells describe the data. The formulas describe the computation. The listeners describe the side effects. The engine evaluates the graph reactively. There's nothing else.

```
                          ┌──────────────────────┐
                          │   Quilt Sheet (JSON) │
                          │                      │
                          │  "a": 1,             │
                          │  "b": 2,             │
                          │  "sum": a + b,       │
                          │  "log": listens sum  │
                          │                      │
                          └──────────┬───────────┘
                                     │
                          ┌──────────▼───────────┐
                          │  Quilt Engine        │
                          │  (TypeScript / Rust) │
                          │                      │
                          │  reactive evaluation │
                          │  memoization         │
                          │  listener firing     │
                          │  federation          │
                          └──────────┬───────────┘
                                     │
              ┌──────────────────────┼──────────────────────┐
              │                      │                      │
       ┌──────▼──────┐        ┌──────▼──────┐        ┌──────▼──────┐
       │   Browser   │        │  Cloudflare │        │  ESP32      │
       │   (TS)      │        │  Worker     │        │  (Rust)     │
       └─────────────┘        └─────────────┘        └─────────────┘
```

The same sheet. The same model. Different runtimes. That's the entire point.

## ✦ The architecture

Quilt is an **ecosystem of linked repos** (37 listed below) organized in 8 layers:

```
                    ╔═══════════════════════════╗
                    ║  L8  Ecosystem / community ║  37 repos, cross-refs
                    ╠═══════════════════════════╣
                    ║  L7  Workflows / demos     ║  30+ work-doing pages
                    ╠═══════════════════════════╣
                    ║  L6  Invisible elves       ║  quilt-elf (5 components)
                    ╠═══════════════════════════╣
                    ║  L5  Embedded orchestrators ║  quilt-swarm, quilt-nomad
                    ╠═══════════════════════════╣
                    ║  L4  Specialized cells     ║  time, vault, vision, zk, flow
                    ╠═══════════════════════════╣
                    ║  L3  Cell + AI core         ║  quilt-core, quilt-ai, quilt-evolve
                    ╠═══════════════════════════╣
                    ║  L2  Federation             ║  quilt-fleet, quilt-mesh, quilt-agent
                    ╠═══════════════════════════╣
                    ║  L1  Hygiene / engineering  ║  LICENSE, CI, Dependabot, ESLint
                    ╚═══════════════════════════╝
```

The first three layers (L1-L3) are the foundation. The next three (L4-L6) are the value-add. The top two (L7-L8) are the experience.

The repos cross-reference each other, and the engineering bar they aim for is the same (not all of them meet it yet): Apache 2.0 license, GitHub Actions CI, CODEOWNERS, SECURITY.md, Dependabot, ESLint.

## ✦ Concrete proof

**1. A Quilt sheet, top to bottom:**

```ts
import { QuiltEngine, parseSheet } from '@superinstance/quilt-core';

const engine = new QuiltEngine('expense-tracker');

// A sheet is YAML: an `id`, and a `cells` array. Each cell has an `id`,
// a `kind`, and the fields its kind needs — a formula's expression
// lives in `expr`.
engine.loadSheet(parseSheet(`
id: expense-tracker
cells:
  # Inputs (the knobs you turn)
  - id: income
    kind: value
    value: 5000
  - id: food
    kind: value
    value: 800
  - id: rent
    kind: value
    value: 1500
  - id: transport
    kind: value
    value: 200

  # Derived (recompute when inputs change)
  - id: total_spent
    kind: formula
    expr: "food + rent + transport"
  - id: savings
    kind: formula
    expr: "income - total_spent"
  - id: savings_rate
    kind: formula
    expr: "savings / income"
`));

// get() is async and returns a CellValue — read .data for the payload
console.log((await engine.get('savings_rate')).data);  // 0.5

await engine.set('food', 1000);  // changed a value
console.log((await engine.get('savings_rate')).data);  // 0.46 (auto-recomputed)
```

[Try it live →](https://superinstance.dev/playground.html)

**2. AI-powered sheets:**

Type "Track my expenses with food, transport, and income". z.ai generates the sheet.

[Try AI sheet →](https://superinstance.dev/ai-sheet.html)

**3. A reflex engine in your browser:**

A reflex engine that learns to respond to "list containers" without an LLM, with <50ms as the target. A request that closely matches a stored reflex skips the LLM.

[Try Pincher →](https://superinstance.dev/pincher.html)

**4. A multi-instance fleet with federation:**

Watch a signal propagate across simulated instances, in one page.

[Try Federation →](https://superinstance.dev/federation.html)

**5. Chaos engineering, K3s style:**

Run 5 failure scenarios (node down, network partition, disk full, API down, etcd down) on a simulated cluster with Kimi-designed recovery thresholds.

[Try Chaos test →](https://superinstance.dev/chaos-test.html)

**6. A live inspector for any sheet:**

Visualize any Quilt sheet as a dependency graph. Click any node to inspect.

[Try Inspector →](https://superinstance.dev/inspector.html)

## ✦ One hash, many languages

If two tiers hold the same data, they should be able to prove it. The rule is
small: write the data as one exact string of JSON, then take its SHA-256.

```ts
import { canonicalHash, canonicalJson, float } from '@superinstance/quilt-core';

const reading = { cell: 'bilge.level', cm: float(40) };
console.log(canonicalJson(reading)); // {"cell":"bilge.level","cm":40.0}
console.log(canonicalHash(reading)); // 67c99fc8…
```

(Newer than npm 0.3.3: use this repository, or the next release.)

What is checked today:

| Tier | Same 43 vectors | Same ledger chain | Checked in CI |
|---|---|---|---|
| Rust ([quilt-rust](https://github.com/SuperInstance/quilt-rust)) | yes | yes | yes, in quilt-rust |
| TypeScript (here) | yes | yes, verify only | yes, here |
| Python (in quilt-rust) | yes | yes | random documents against TypeScript, here |
| Go (in quilt-rust) | yes | no, it has its own | no, run by hand |

[quilt-c](https://github.com/SuperInstance/quilt-c),
[quilt-verilog](https://github.com/SuperInstance/quilt-verilog) and
[quf-vhdl](https://github.com/SuperInstance/quf-vhdl) carry the cell model in
their own forms and do not take part in this hash. The rules, the JavaScript
traps, and why this is not RFC 8785 are in
[canonical JSON](./docs/canonical-json.md).

## ✦ The repos

What each one *is* today, gone through on 24 December 2026. An essay can be the best part: the COBOL one explains a cell as well as anything here.

| # | Repo | What it does | Today |
|---|---|---|---|
| 1 | [quilt](https://github.com/SuperInstance/quilt) | The core engine. 9 cell kinds, reactive evaluation. | runs |
| 2 | [quilt-rust](https://github.com/SuperInstance/quilt-rust) | Rust port. Sync core, async cells. | runs |
| 3 | [quilt-live](https://github.com/SuperInstance/quilt-live) | The whole engine in one HTML file. 70KB. | runs, 71 of 84 example sheets clean |
| 4 | [quilt-esp32](https://github.com/SuperInstance/quilt-esp32) | no_std Rust for ESP32. | sketch; one firmware spike |
| 5 | [quilt-mesh](https://github.com/SuperInstance/quilt-mesh) | Two cross-repo experiments, and a sketch of a cell mesh. | experiments |
| 6 | [quilt-agent](https://github.com/SuperInstance/quilt-agent) | Agent substrate. 5 SDK primitives. | an example to run |
| 7 | [quilt-time](https://github.com/SuperInstance/quilt-time) | Time travel for cells: history, forks, replay. | runs |
| 8 | [quilt-vault](https://github.com/SuperInstance/quilt-vault) | Encrypted secret cells. | runs |
| 9 | [quilt-vision](https://github.com/SuperInstance/quilt-vision) | Vision cells: object detection, OCR. | design; the demo is a mock |
| 10 | [quilt-zk](https://github.com/SuperInstance/quilt-zk) | Zero-knowledge cells. | sketch; nothing is zero-knowledge yet |
| 11 | [quilt-flow](https://github.com/SuperInstance/quilt-flow) | Cells as nodes and wires, laid out and exported as a sheet. | runs; no drag and drop yet |
| 12 | [quilt-cloudflare](https://github.com/SuperInstance/quilt-cloudflare) | Cloudflare Workers runtime. | values, formulas and router rules run; programs do not on Workers |
| 13 | [quilt-ai](https://github.com/SuperInstance/quilt-ai) | AI cell kinds. 4 providers. | runs |
| 14 | [quilt-evolve](https://github.com/SuperInstance/quilt-evolve) | Self-evolving cells. RLAIF. | runs |
| 15 | [quilt-codespace](https://github.com/SuperInstance/quilt-codespace) | GitHub Codespaces runtime. | the HTTP store runs; no formulas yet |
| 16 | [quilt-jetson](https://github.com/SuperInstance/quilt-jetson) | NVIDIA Jetson runtime. CUDA. | runs; not checked on a Jetson |
| 17 | [quilt-rag](https://github.com/SuperInstance/quilt-rag) | Production RAG as cells. | runs |
| 18 | [quilt-fleet](https://github.com/SuperInstance/quilt-fleet) | Multi-instance federation. | runs |
| 19 | [quilt-elf](https://github.com/SuperInstance/quilt-elf) | Invisible elves. LLM-powered background workers. | parts; no tasks to do yet |
| 20 | [quilt-pincher](https://github.com/SuperInstance/quilt-pincher) | Reflex engine as Quilt cells. | runs |
| 21 | [quilt-base](https://github.com/SuperInstance/quilt-base) | Minimal container base images. | recipes; no image published |
| 22 | [quilt-swarm](https://github.com/SuperInstance/quilt-swarm) | Docker Swarm control plane. | runs; not checked on a cluster |
| 23 | [quilt-core-os](https://github.com/SuperInstance/quilt-core-os) | Immutable Ubuntu Core appliance. | design and drafts |
| 24 | [quilt-k3s](https://github.com/SuperInstance/quilt-k3s) | K3s chaos testing framework. | the tool runs; no result recorded |
| 25 | [quilt-nomad](https://github.com/SuperInstance/quilt-nomad) | HashiCorp Nomad control plane. | runs; not checked on a cluster |
| 26 | [quilt-tutor](https://github.com/SuperInstance/quilt-tutor) | **Polyformalism:** Quilt in PLATO Tutor (1970). | essay, with untried source |
| 27 | [quilt-pydantic-ai](https://github.com/SuperInstance/quilt-pydantic-ai) | **Polyformalism:** Quilt as a Pydantic-AI agent. | runs |
| 28 | [quilt-mojo](https://github.com/SuperInstance/quilt-mojo) | **Polyformalism:** Quilt in Mojo. | essay, with a Python reference that runs |
| 29 | [quilt-julia](https://github.com/SuperInstance/quilt-julia) | **Polyformalism:** Quilt in Julia. | essay |
| 30 | [quilt-chapel](https://github.com/SuperInstance/quilt-chapel) | **Polyformalism:** Quilt in Chapel. | essay |
| 31 | [quilt-cobol](https://github.com/SuperInstance/quilt-cobol) | **Polyformalism:** Quilt in COBOL. | essay |
| 32 | [quilt-c](https://github.com/SuperInstance/quilt-c) | **Polyformalism:** Quilt in C. | runs |
| 33 | [quilt-cpp](https://github.com/SuperInstance/quilt-cpp) | **Polyformalism:** Quilt in C++. | essay |
| 34 | [quilt-csharp](https://github.com/SuperInstance/quilt-csharp) | **Polyformalism:** Quilt in C#. | essay |
| 35 | [quilt-metal](https://github.com/SuperInstance/quilt-metal) | **Polyformalism:** Quilt in Metal. | essay |
| 36 | [quilt-swift](https://github.com/SuperInstance/quilt-swift) | **Polyformalism:** Quilt in Swift. | essay |
| 37 | [quilt-radio-orchestrator](https://github.com/SuperInstance/quilt-radio-orchestrator) | Fetalized-egg pattern. Bootstrap Quilt radio-theater sheets from a seed. | runs |

Plus the [live workspace](https://superinstance.dev/workspace.html) with 30+ work-doing tool pages, and the [polyformalism page](https://superinstance.dev/polyformalism.html) that compares 12 languages, TypeScript included.

The polyformalism repos all express the same model in different language constraints. [See the comparison →](https://superinstance.dev/polyformalism.html)

## ✦ Why you should care

If you've ever wished your system was simpler. If you've ever had a service that depended on five other services and you couldn't keep track of the dependencies. If you've ever wanted a config file that was also a program. If you've ever wanted one model that runs in the browser, the server, and the embedded device. If you've ever wished your software was more like a spreadsheet — reactive, visual, easy to change.

This is for you.

## ✦ Gallery

The grid, rendered the way the fleet sees it — every cell a lit address on the dark, brass traces stitching them into one sheet.

<p align="center">
  <img src="assets/gallery-quilt.jpg" alt="A glowing spreadsheet spread across a dark ship chart table — every cell a small warm window with a different tiny machinery inside, thin brass traces connecting the lit cells, midnight navy and honey amber" width="720"><br>
  <em>The sheet as the chart table sees it — a grid of live, addressable capabilities, each cell its own lit window on the dark.</em>
</p>

<p align="center">
  <img src="assets/slot-quilt.jpg" alt="A living spreadsheet on a dark chart table — one cell a waveform, one a map, one a paragraph, one a wireframe — thin brass traces running between the lit cells" width="720"><br>
  <em>One grid, many kinds of cells — a waveform, a map, a paragraph, and a wireframe all answering from the same sheet.</em>
</p>

<p align="center">
  <img src="assets/quilt-ts-flux-deck.jpg" alt="The quilt deck, TypeScript edition — cell cards spread across midnight navy, each card a small lit machine, brass traces stitching between them" width="720"><br>
  <em>The deck, TypeScript edition — the same nine cell kinds, dealt out and wired together.</em>
</p>

<p align="center">
  <img src="assets/reference-quilt-cells.jpg" alt="The reference sheet — a glowing spreadsheet like the bar itself, every cell a small lit address, one cell mid-keystroke answering back, ledger lines like planking" width="720"><br>
  <em>The reference sheet the grid grew from — every cell a lit address, one mid-keystroke, answering back.</em>
</p>

## ✦ Where this comes from

A spreadsheet is a build system in disguise. That is how
[Build Systems à la Carte](https://www.microsoft.com/en-us/research/uploads/prod/2020/04/build-systems-jfp.pdf)
reads Excel, and it is the right map for Quilt too. `set()` marks everything
downstream as stale (a dirty bit), and nothing is recomputed until you `get()`
it, which [Adapton](https://people.mpi-sws.org/~hammer/adapton-pldi2014.pdf)
calls demand-driven. (The exception is a formula that a subscriber or a listener
watches: `set()` works it out, to tell them. `eager: true` does so for every
formula.) There
is no early cutoff: set a cell to the value it already had, and its dependents
still recompute when asked. Quilt re-runs whole formulas. It does not work out
the small change in the answer from the small change in the input, as
[DBSP](https://arxiv.org/abs/2203.16684) does, and it does not iterate to a
fixed point, as
[differential dataflow](https://www.microsoft.com/en-us/research/publication/differential-dataflow/)
can. A formula that depends on itself through others is an error, not a loop.

Quilt is also one face of a larger idea: see
[synergies with the SuperInstance fleet](./docs/synergies.md).

## ✦ License

Apache 2.0. See [LICENSE](./LICENSE).

---

**The point is not the 37 repos. The point is the one model.**
