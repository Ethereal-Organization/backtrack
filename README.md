# backtrack

**See every step your regex takes.**

A regex backtracking profiler, ReDoS detector and explainer. One HTML file, one CLI, one small library. No dependencies, no build tools, no telemetry, no network calls.

```
/(a+)+$/  on  "aaaaaaaaaaaaaaaaaaaaaaaaaa!"
              ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▂▂▃▃▄▄▅▅▆▆▇▇█
                                       ▲ position 26 · 39,468 visits
```

Regex testers tell you *that* a pattern did not match. `backtrack` tells you *why*: which instruction it was on, where in the string it was, how deep the choice stack was, and — the number nobody shows you — **how many times it went back to each character**.

![backtrack's UI on (a+)+$ against a run of a's: no match, 400,000 engine steps, and a heat map that runs from cold grey to red across the input](docs/screenshot.png)

*`(a+)+$` on 26 `a`s and a `!`: every position re-tested, the last one 39,468 times. The step debugger below the heat map shows the instruction that caused it.*

---

## Why

Catastrophic backtracking is a real vulnerability class ([CWE-1333](https://cwe.mitre.org/data/definitions/1333.html)) and a real Friday-afternoon bug:

- `redos-detector` and `recheck` tell you a pattern is unsafe, as a boolean.
- `regex101` and friends show you a match, not the 12 million failed attempts behind it.
- `regex-vis` draws the syntax tree; it does not run your string.

The gap is the *walk*. This project is a working backtracking engine with the lights on.

## What you get

- **Heat map of backtracking** — every position coloured by visit count, log scale. The hot character is your bug.
- **Step debugger** — play/pause/scrub through the exact instruction stream, with the compiled program, the current input position and the capture slots beside it.
- **Complexity verdict** — runs the pattern on longer inputs built from its own characters, fits `steps ≈ n^k`, and reports `linear` / `watch` / `risky` / `catastrophic`, with the measured curve.
- **Plain-English reading** of the pattern, generated from the AST.
- **CLI gate for CI** — fail a build when a pattern is catastrophic.
- **Library** — use the engine directly, get the trace and the visit counts.

## Quick start

Nothing to install. Open the prebuilt single file:

```
dist/backtrack.html
```

That file has the engine and the UI inlined. Double-click it, use it offline, email it to someone.

Working on the app? The modular version needs a server because browsers block ES modules over `file://`:

```bash
npm start          # http://127.0.0.1:4173
npm test           # differential tests against native RegExp
npm run build      # regenerate dist/backtrack.html
```

## CLI

```bash
node cli.js "(a+)+$" "aaaaaaaaaaaaaaaaaaaaaaaaaa!"
```

```
backtrack · regex backtracking profiler
────────────────────────────────────────────────────
  pattern  /(a+)+$/
  input    "aaaaaaaaaaaaaaaaaaaaaaaaaa!" (27 chars)
  result   NO MATCH
  steps    250,000 (step limit reached) across 1 start position(s)

  backtracking heat (visits per position, log scale)
  aaaaaaaaaaaaaaaaaaaaaaaaaa!
  ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▂▂▃▃▄▄▅▅▆▆▇▇█
  hottest: position 26 · 39,468 visits

  captured
    #1               unmatched

  complexity  CATASTROPHIC  exponential  exponential blow-up — a short input can hang the process (ReDoS)
      9 chars        2,417 steps  █
     13 chars       38,893 steps  ██████████████
     17 chars      60,000+ steps  ████████████████████████

  ! nested unbounded quantifier (a+)+ — every extra matching character can multiply the work
```

Useful flags:

```bash
node cli.js "^\w+@\w+$" --file emails.txt --flags i     # profile a real corpus
node cli.js "(a|aa)+$" "$(python -c 'print("a"*30)')"  # no shell quoting tricks needed
node cli.js "pattern" "text" --json                    # machine-readable
node cli.js "(a+)+$" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!" --ci   # exit 2 → CI gate
```

Exit codes: `0` fine, `1` usage/syntax error, `2` catastrophic under `--ci`.

## Library

```js
import { search, analyze, explain } from './engine/index.js';

const result = search('(a+)+$', 'aaaa!', { trace: true, traceLimit: 5000 });

result.matched;   // false
result.steps;     // how much work the engine did
result.capped;    // true if it hit the step budget instead of finishing
result.visits;    // Uint32Array — visits per input position
result.trace;     // [{ ip, sp, kind: 'consume' | 'fail' | 'split' | 'backtrack' | ... }]
result.groups;    // [{ index, name, text, start, end }]

analyze('(a+)+$').verdict;   // 'catastrophic'
explain(result.ast);         // [{ depth, text, tone }, ...]
```

## Supported syntax

| Feature | Supported |
| --- | --- |
| Literals, `.`, escapes (`\n \t \xHH \uHHHH \u{...} \cX`) | ✅ |
| Character classes, ranges, negation, `\d \D \w \W \s \S` | ✅ |
| Groups: capturing, `(?:non-capturing)`, `(?<named>...)` | ✅ |
| Alternation `|` | ✅ |
| Quantifiers `* + ? {n} {n,} {n,m}`, greedy and lazy (`*?`) | ✅ |
| Anchors `^ $`, word boundaries `\b \B`, flags `i m s` | ✅ |
| Backreferences `\1`, `\k<name>` | ✅ |
| Lookahead / lookbehind `(?=) (?!) (?<=) (?<!)` | ❌ throws a clear error |
| Possessive quantifiers, `\p{...}` property escapes | ❌ throws a clear error |
| Astral-plane code points | ⚠️ matched per UTF-16 code unit |

Unsupported syntax fails loudly with an offset rather than silently producing a wrong answer. That matters more in a debugger than in a matcher.

## How it works

```
pattern ──▶ parse.js ──▶ AST ──▶ compile.js ──▶ bytecode ──▶ vm.js ──▶ trace + visits
                                     │                                    │
                                     └──────────── disassemble ───────────┴──▶ app/main.js
```

1. **`engine/parse.js`** — hand-written recursive-descent parser for JS-flavoured regex. No `RegExp` constructor anywhere: the pattern has to be understood, not delegated.
2. **`engine/compile.js`** — AST → a twelve-instruction language (`char`, `any`, `class`, `split`, `jmp`, `save`, `assert`, `backref`, `reset`, `mark`, `progress`, `match`). `{n,m}` becomes a flat chain of `split`s. Loops whose body can match the empty string get a `mark`/`progress` pair, and every repetition iteration starts by `reset`ting the groups it contains.
3. **`engine/vm.js`** — single-threaded backtracking VM with an explicit choice-point stack. Every instruction records `{ ip, sp, kind }`; every character test increments `visits[sp]`. That array *is* the heat map.
4. **`engine/redos.js`** — pumps the pattern with characters it cares about, measures steps at increasing lengths, least-squares fits the exponent, and ranks the result. Heuristic, labelled as such.
5. **`app/main.js`** — the UI: heat map, step player, bytecode view, capture table, complexity bars. No framework.

### Why not just wrap `RegExp`?

You cannot ask V8 which position it re-tested 12 million times. Instrumenting your own engine is the only way to get that number — and writing the engine is what makes the debugger honest about what it shows.

### Tests

`npm test` checks the engine against **native `RegExp`** as an oracle: match offset, matched text and *every capture group*. If the hand-written engine and V8 disagree, the build fails.

- **Curated corpus** (~50 patterns): groups, laziness, backreferences, boundaries, flags, `[]`/`[^]`, `{n,m}` chains.
- **Differential fuzz** (~5,000 cases): every atom × quantifier, two-piece compositions like `(a?)(a*)?`, and nested/empty loops such as `((a)|(b))*`, `(a??)*(b?)`, `(a*)*b`.

The fuzz exists because captures around repetition are where engines quietly diverge. Two ECMA-262 rules are implemented explicitly for that reason:

1. **A zero-width iteration is rejected** once the minimum is satisfied — so `/(a?)?/` leaves its group *unmatched*, and `/(a??)*(b?)/` on `"a"` matches `"a"` rather than `""`.
2. **Groups inside a repetition are cleared at each iteration** — so `/((a)|(b))*/` on `"ab"` leaves `(a)` unmatched even though it matched first.

Without those, a debugger shows captures the real engine would never produce.

## Limits (read these)

- The complexity verdict is a **heuristic**: it pumps a few characters and fits a curve. It can miss a pattern whose worst case needs a specific structure, and it can flag a pattern that is technically quadratic but fast in practice. The heat map is the evidence; the verdict is the headline.
- Lookaround is not implemented yet. `(?=...)` throws.
- The engine is built for observation, not throughput. Do not put it in a hot loop; use `RegExp` for matching and this for understanding.
- Input length in the UI is capped for sanity (visits are counted for all characters; the heat strip shows the first 300).

## Roadmap

- Lookahead/lookbehind (compile to sub-programs)
- Atomic groups and possessive quantifiers (they *fix* ReDoS, so a debugger should model them)
- Compare two patterns side by side, same input
- Export a trace as JSON/SVG for bug reports

## License

MIT. Do what you want; a link back is nice.
