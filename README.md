# Cutlist

A price-aware **1D cutting-stock optimiser** for timber, pipe, tube, bar and any other linear material.

Most cut-list calculators minimise waste only. Cutlist prices every stock piece and finds the **cheapest shopping list**, then also solves the least-waste objective so you can see exactly what the cheaper plan costs in offcuts.

- **Price mode**: minimise total purchase price, then total material used, then prefer longer reusable offcuts.
- **Waste mode**: minimise total material purchased, then price, then prefer longer reusable offcuts.
- Both are solved on every run and compared side by side.

## Features

- Timber profiles hold the stock: lengths with **price per piece**, and an optional quantity limit (blank = unlimited).
- Parts with labels, lengths and quantities.
- **Project setup.** Kerf / blade width, left and right end trims, a minimum reusable offcut and the solver's effort, set once per project and shared by every job in it.
- Exact branch-and-bound search over cutting patterns.
- **Named projects.** The switcher in the header opens a project manager: save the open tabs as a project, switch between projects, rename, duplicate or delete them. The active project auto-saves, so everything is restored after a reload or browser restart.
- **Multiple job tabs per project.** Each tab keeps its own parts, settings, results and price/waste view, and cuts from the timber profile it selects. Add, rename (double-click), duplicate and close jobs.
- **Timber profiles.** Each job cuts from the stock of one timber profile: its size (thickness, width, species) and the lengths and prices it can be bought in. Keep profiles on the **Timber profiles** page, pick one when you add a job, and change it at any time. Editing a profile updates every job that uses it.
- **Server sync.** Projects and timber profiles save to the browser first and also sync to a small server, so they follow you between browsers and devices. Work offline and the changes sync when the server is back. Run it with Docker or `npm start`.
- **Explicit saving too.** Everything auto-saves continuously and the project manager has **Save now** plus a saved-at indicator.
- **Proven optimal** badge when the search completes; honest **best found** status otherwise.
- Visual board diagrams, per-board cut sequences, shopping list, and a material breakdown.
- Copy the plan as text, or print it for the workshop.
- Metric millimetres and AUD (prices per stock piece).
- Responsive layout and print styles.

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # solver correctness vs brute force
npm run build      # type-check and production build
npm run preview    # serve the production build
```

The app opens with a blank job. Add a timber profile with the stock you can buy (the job's panel offers the way there), select it for the job, add the parts you need, then press **Optimise**. Use **+** for another job; it asks which timber profile the job cuts for.

Everything saves to the browser on its own. To also keep projects and timber profiles on a server, see [Running with Docker](#running-with-docker).

## Why price optimisation is different

Choosing the cheapest *per metre* stock is not the same as choosing the cheapest *combination* of boards. Short offcuts, quantity limits and kerf all change the answer. Cutlist compares complete cutting plans:

- one long board versus several short ones
- cheap limited stock (offcuts) versus an unlimited length
- the extra material a lower price may cost you

A line under the plan's title sums up the trade-off between the two plans, and the switch beside the title flips between them. For example, for a shelving job that can be cut either from four cheap 1.2 m offcuts or from full-length boards:

| Plan | Price | Waste |
| --- | ---: | ---: |
| Cheapest | $75.50 | 1,000 mm |
| Least waste | $79.20 | 400 mm |

The cheapest plan saves $3.70 and uses the four cheap 1.2 m offcuts; the least-waste plan buys 600 mm less material.

## Projects

Click the project name in the header to open the project manager. A project is a saved set of tabs, so you can keep separate jobs for different rooms, customers or stock lists.

- **Save current tabs as…** copies the open tabs (including solved plans) into a new named project and switches to it. Use this to keep a baseline and then experiment in the copy.
- **New project** starts a fresh project with one blank job tab.
- **Open** a project to restore its tabs and results; the active project is remembered.
- **Rename** a project inline; **Delete** removes it after a confirmation (the last project cannot be deleted).
- **Save now** writes immediately; otherwise changes save automatically as you work. The manager shows the last saved time.
- Every project's tabs, inputs and solved plans are restored after a reload or browser restart.
- The previous single workspace (`cutlist.workspace.v1`, and before that `cutlist.job.v1`) is migrated into **Project 1** on first load.

Projects and timber profiles are saved to browser `localStorage` first, so the app works on its own. When the sync server is running (see [Running with Docker](#running-with-docker)) they sync to it as well; the manager shows whether it is in use and the footer says so. If the solved plans make the browser storage too large, the jobs and tabs are still saved and a warning appears in the manager; the server keeps solved plans in full.

### Sync in detail

- Each project and timber profile is one record on the server. Only records that changed are sent, and only after the browser copy is saved.
- Updates are guarded by a revision: a change is sent with the revision this browser last saw, so two devices cannot silently overwrite each other.
- If a record was changed elsewhere in the meantime, the server refuses the update. The app keeps the server's version and saves your unsynced copy as a new **“Name (recovered)”** project or profile, so neither version is lost.
- Changes made while the server is unreachable stay queued in the browser and sync when it is back. Other devices' changes appear the next time the page loads or the network reconnects.
- Which project is open is a per-browser preference and is not synced.

## Project setup

The cutting setup belongs to the project, not to the job: **Setup**, beside the project's name in the header, opens it. It holds the kerf / blade width, the left and right end trims, the minimum length for an offcut to count as reusable, and the solver's effort.

- Every job in the project is cut and solved with it, so one saw setting serves a whole cut list.
- Changing it is a change of inputs, like editing a part: the project's solved plans are marked out of date and keep their old plan on view until they are optimised again.
- **Save current tabs as…** copies it with the tabs, so the copy starts out cutting exactly as the original did and can then be given its own setup.
- A project saved before the setup was shared, when each job carried its own, takes the setup of the job that was open at the time. A job that had been cut with another setup is marked out of date; nothing is lost.

## Timber profiles

Each job in a project cuts the parts for **one timber size**, such as the 90 × 45 joists of a deck. A timber profile is such a size together with the stock it can be bought in:

- its **size**: thickness and width in millimetres, and an optional species or grade;
- its **stock lengths**: each with a price per piece and an optional quantity (blank = unlimited).

A job keeps no stock of its own. It selects a profile and is cut from that profile's stock, so the lengths and prices are entered once per size:

- The **Timber profiles** page (`/timber-profiles`, reached from the header on any page) lists them. **New timber profile** adds one; its name follows the size and species you type ("90 × 45 Pine MGP10") until you give it a name of your own. **Edit** changes one in place, stock included, and **Delete** removes it after a confirmation that says how many jobs use it.
- **+** on the job tabs starts a new job by asking for its profile and name. The job is named after its profile to begin with.
- The job's **Timber profile** section changes the selection at any time, and shows, read-only, the stock the job cuts from.
- A profile is shared by every job that selects it. Editing its lengths or prices is a change of inputs to all of them: their solved plans are marked stale and are re-optimised from the new stock. A stock item that only one job should use (some offcuts in the shed, say) belongs in a profile of its own.
- Each profile shows how many jobs, across every project, select it.
- A job keeps its selection even if its profile is deleted. Its panel then says the profile is gone, and the job has no stock until another is selected.
- Profiles sync like projects.

Timber profiles replace the earlier **stock profiles**, and the stock table each job used to have. Stock profiles saved before keep their names and stock rows on the new page, with the size left blank until you fill it in. Jobs saved before keep their parts and settings; their stock rows are not carried over, so each needs a profile selected before it can be solved again.

## Running with Docker

```bash
docker compose up --build     # http://localhost:8787
```

The image builds the app and runs a dependency-free Node server that serves it and stores projects and timber profiles in a SQLite file inside the `cutlist-data` volume. The file survives `docker compose restart`, `stop` and `down`; use `docker compose down -v` to erase it.

Without Docker:

```bash
npm run build
npm start                     # serves dist/ and the API on http://127.0.0.1:8787
```

For development, run `npm run dev` and `npm run dev:server` in two terminals: Vite proxies `/api` to the server, and reloads still come from Vite. With no server running the app simply stays browser-only.

Settings, as environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` (Docker: `0.0.0.0`) | Listen address. |
| `PORT` | `8787` | Listen port. |
| `DATA_DIR` | `.data` (Docker: `/data`) | Where `cutlist.sqlite` is kept. |
| `CUTLIST_ALLOWED_HOSTS` | none | Extra hostnames allowed to call the API, comma separated. |
| `CUTLIST_ALLOWED_ORIGINS` | none | Origins allowed to call the API cross-origin, e.g. a separately hosted static build. |

The API has **no authentication**; it is meant for a trusted network. Put it behind a reverse proxy that adds login before exposing it more widely, and list the proxy's hostname in `CUTLIST_ALLOWED_HOSTS`. Requests through any other hostname are refused, which blocks DNS-rebinding attacks from web pages; `localhost` and IP addresses always work.

## Multiple jobs in a project

The strip under the header is a set of workspace tabs for the **active project**. Each tab owns a complete job and its result:

- **+** adds a job: a dialog asks for its timber profile (see [Timber profiles](#timber-profiles)) and its name. The name starts as the profile's; a job can also start with no profile.
- **Duplicate** copies the active job and its solved plan; edit the copy's prices or quantities and optimise it to compare.
- Double-click a tab name, or use **Rename**, to rename it.
- A dot shows each tab's state: grey = not solved, amber = inputs changed, green = up to date, red = error. A spinner means it is solving.
- Closing the last remaining tab is disabled; add a new tab first if you want to start over.


## How the solver works

The solver lives in `wasm/src/lib.rs`, compiled to WebAssembly and run in a Web Worker so the UI stays responsive.

1. **Enumerate maximal cutting patterns.** A pattern is a set of parts that fills one stock piece and cannot take another demanded part. Maximal patterns are sufficient for an optimum.
2. **Branch and bound on the longest remaining part.** Every board that contains it is tried. Boards are matched to stock with quantity limits.
3. **Exact transposition table.** The residual state is (remaining part counts, remaining limited stock). States are encoded as a mixed-radix integer and memoised with the best accumulated cost, so equivalent board orders and duplicate packings are explored once.
4. **Bounds.** Price mode uses a fractional knapsack lower bound priced per usable length, plus a board-count bound. Waste mode uses a kerf/trim-aware length bound. The transposition table and incumbent comparison apply the reusable-offcut tie-break.

The search reserves 40% of the effort budget for pattern generation and the rest for branch and bound. If a limit is reached, the best plan found is returned with `proven: false`; the UI shows **Best found** and a note. Typical jobs with around 30 parts and 10 part types are proved optimal within the 10 s default. Larger jobs benefit from the 30 s / 60 s effort settings.

Some conventions:

- Kerf is charged **between** parts on a board. The final saw cut comes out of the offcut.
- Trims are removed from both ends before packing.
- Offcuts at least as long as the minimum offcut are reported as reusable; shorter remnants are scrap.
- Lengths are integer micrometres and prices integer cents internally, so all arithmetic is exact.
- Stock price is per piece, in AUD.

## Rebuilding the WASM solver

The compiled module is in `src/wasm/pkg/`, so a normal `npm install && npm run dev` does **not** need Rust.

To rebuild it:

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.126
npm run build:wasm
```

The worker loads the WASM module when a job is solved. If the module cannot be loaded, the app reports the error instead of silently producing a plan.

## Tests

```bash
npm test
```

- `src/lib/wasm.test.ts` compares the Rust/WASM solver against an independent brute-force bin-packing oracle on **120 random small jobs**, covering price/waste objectives, kerf, trims, quantities and infeasible jobs.
- Fixed cases cover objective selection, reusable-offcut preference, kerf accounting, trims, stock limits, invalid parts and parts that are too long.
- `src/lib/job.test.ts` checks that the canonical job key survives save/reload and changes when inputs change, so tabs do not lose their plans on reload.
- `src/lib/projects.test.ts` checks project save/restore, migration of the previous workspace into Project 1, solved-plan persistence and copy-isolation of tab ids.
- `src/lib/timberProfiles.test.ts` checks timber profile save/restore and normalisation, their stock rows, the carry-over from the earlier stock profiles, and the count of jobs using each profile.
- `src/lib/workspace.test.ts` checks that each job keeps its selected profile through a save and reload, that a job is cut from its profile's stock and keeps none of its own, when a solved plan counts as stale, how new jobs are named, and that a project's cutting setup is shared by its jobs, reaches those saved before it was shared, and marks their plans out of date when it changes.
- `src/lib/remote.test.ts` drives the sync engine against a fake server: start-up reconcile, offline queues, revision conflicts and recovery copies, lost replies, and edits or deletions made while a sync is running.
- `server/index.test.ts` runs the real server over HTTP against a temporary database: the API contract, validation, preconditions, access rules, static serving, persistence across a restart, and the rename of the old stock-profiles table.

Browser smoke test (needs Chrome and a running app):

```bash
npm run dev                        # or: npm start, or Docker
node scripts/check.mjs             # BASE_URL=... CHROME_PATH=... also accepted
```

It covers typing a job, solving, tabs, projects and timber profiles, and reloads to check persistence. Pass `EXPECT_SERVER=1` to also require that the server is syncing, as with Docker or `npm start`.

Two-device sync check (needs Chrome and an **empty** server, e.g. right after `docker compose down -v && docker compose up -d`):

```bash
node scripts/check-sync.mjs
```

It drives three independent browser profiles: a fresh device must adopt the server's library without writing to it, two devices editing the same project must both keep their work, and a later device must see the result.

Solver benchmark:

```bash
node scripts/bench-wasm.mjs
```

## Project layout

```
src/
  main.tsx               mounts the app in its router
  App.tsx                app state, workers, persistence, sync wiring, and the two pages' wiring
  components/            inputs, results, board bars, workspace tabs, project manager, new-job dialog, project setup dialog, timber profiles page, stock rows, shared header and footer, icons
  lib/
    solverTypes.ts        shared wire types for the WASM solver
    solver.worker.ts      loads WASM and runs it off the main thread
    projects.ts           project library, persistence and migration
    timberProfiles.ts     timber profiles, the jobs using them, and their browser persistence
    remote.ts             sync engine, server API client and pending-change state
    workspace.ts          job tabs, the cutting setup they share, and workspace normalisation
    job.ts                rows, defaults, unit conversion
    format.ts             mm / m / AUD formatting
    planText.ts           copyable plan text
    *.test.ts             correctness tests
  wasm/pkg/               generated WASM + JS glue (committed)
wasm/
  Cargo.toml
  src/lib.rs              Rust solver
server/
  index.mjs               persistence server: JSON API, SQLite storage, serves dist/
  index.test.ts           API tests
scripts/                  benchmark, browser smoke test and two-device sync check
Dockerfile                multi-stage build; runtime is Node only
docker-compose.yml        app on :8787 with a named data volume
```

## Not included (yet)

- Mitre/angle cuts, sheet cutting or circle packing.
- Multi-material grouping in one job (each job is one timber profile; use one job per size).
- Accounts: the sync server has no login and keeps one shared library for everyone who can reach it.
- Import/export of project files.
- Currency selection (AUD is fixed in the UI; prices are currency-agnostic internally).
- A browser-independent CLI for the Rust solver.
