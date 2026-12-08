#!/usr/bin/env node
/**
 * backtrack — profile a regex from the terminal.
 *
 *   node cli.js "(a+)+$" "aaaaaaaaaaaaaaaaaaaaaaaa!"
 *   node cli.js "^\w+@\w+$" --file emails.txt --flags i
 *   node cli.js "(a|aa)+$" -t "$(python -c 'print("a"*30)')" --json
 *
 * Exit codes: 0 done, 1 usage/syntax error, 2 --ci and the pattern is
 * catastrophic (so you can use it as a build gate).
 */

import { readFileSync } from 'node:fs';
import { search, analyze } from './engine/index.js';

const BARS = ' ▁▂▃▄▅▆▇█';
const COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

const paint = (code) => (text) => (COLOR ? `\u001b[${code}m${text}\u001b[0m` : text);
const bold = paint('1');
const dim = paint('2');
const red = paint('31');
const green = paint('32');
const yellow = paint('33');
const cyan = paint('36');
const magenta = paint('35');

class UsageError extends Error {}

function usage(message) {
  if (message) {
    console.error(`${red('error')} ${message}\n`);
    console.error(`usage: backtrack <pattern> [text] [options]

  -t, --text <string>     text to test (otherwise the 2nd positional argument)
  -f, --flags <flags>     regex flags, e.g. "im"
      --file <path>       read the text from a file
      --limit <n>         max engine steps (default 250000)
      --json              machine-readable report
      --no-analysis       skip the complexity analysis
      --ci                exit 2 when the pattern is catastrophic
      --                  end of options (for patterns that start with "-")
  -h, --help`);
    process.exitCode = 1;
  } else {
    console.log(`usage: backtrack <pattern> [text] [options]

  -t, --text <string>     text to test (otherwise the 2nd positional argument)
  -f, --flags <flags>     regex flags, e.g. "im"
      --file <path>       read the text from a file
      --limit <n>         max engine steps (default 250000)
      --json              machine-readable report
      --no-analysis       skip the complexity analysis
      --ci                exit 2 when the pattern is catastrophic
      --                  end of options (for patterns that start with "-")
  -h, --help`);
    process.exitCode = 0;
  }
  throw new UsageError();
}

function parseArgs(argv) {
  const options = { flags: '', text: null, file: null, limit: 250000, json: false, analysis: true, ci: false };
  const positional = [];
  let endOfOptions = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (endOfOptions) {
      positional.push(arg);
      continue;
    }
    if (arg === '--') {
      endOfOptions = true;
    } else if (arg === '-h' || arg === '--help') usage();
    else if (arg === '-f' || arg === '--flags') options.flags = argv[++i] ?? '';
    else if (arg === '-t' || arg === '--text') options.text = argv[++i] ?? '';
    else if (arg === '--file') options.file = argv[++i] ?? '';
    else if (arg === '--limit') options.limit = Number(argv[++i]);
    else if (arg === '--json') options.json = true;
    else if (arg === '--no-analysis') options.analysis = false;
    else if (arg === '--ci') options.ci = true;
    else if (arg.startsWith('-') && arg !== '-') usage(`unknown option ${arg}`);
    else positional.push(arg);
  }

  const pattern = positional[0];
  if (pattern === undefined) usage('no pattern given');
  if (options.text === null) options.text = positional[1] ?? '';
  if (options.file) options.text = readFileSync(options.file, 'utf8').replace(/\r?\n$/, '');
  if (!Number.isFinite(options.limit) || options.limit <= 0) usage('--limit must be a positive number');
  // Gating on a verdict you skipped measuring would always pass.
  if (options.ci) options.analysis = true;

  return { pattern, options };
}

const commas = (n) => n.toLocaleString('en-US');

function windowed(text, visits, width) {
  if (text.length <= width) return { slice: text, offset: 0, visits };
  let hottest = 0;
  for (let i = 1; i < visits.length; i++) if (visits[i] > visits[hottest]) hottest = i;
  const half = Math.floor(width / 2);
  const start = Math.max(0, Math.min(text.length - width, hottest - half));
  return {
    slice: text.slice(start, start + width),
    offset: start,
    visits: visits.slice(start, start + width + 1),
  };
}

function renderHeat(text, visits, width) {
  const { slice, offset, visits: local } = windowed(text, visits, width);
  let max = 1;
  for (const value of local) max = Math.max(max, value);

  const display = [...slice].map((ch) => (ch === '\n' ? '⏎' : ch === '\t' ? '⇥' : ch)).join('');
  const bars = [...slice]
    .map((_, index) => {
      const value = local[index] ?? 0;
      if (!value) return ' ';
      // A position visited once is the *coldest* thing the engine can do, so a
      // pattern with no backtracking at all must render as low ticks, not a
      // wall of full blocks.
      if (max <= 1) return BARS[1];
      const ratio = Math.log(value) / Math.log(max);
      const level = Math.min(8, Math.max(1, 1 + Math.round(ratio * 7)));
      return BARS[level];
    })
    .join('');

  let hottest = 0;
  for (let i = 1; i < local.length; i++) if ((local[i] ?? 0) > (local[hottest] ?? 0)) hottest = i;

  const prefix = offset > 0 ? '…' : '';
  const suffix = offset + width < text.length ? '…' : '';

  return {
    textLine: `  ${prefix}${display}${suffix}`,
    barLine: `  ${prefix ? ' ' : ''}${bars}${suffix ? ' ' : ''}`,
    hottest: { index: offset + hottest, visits: local[hottest] ?? 0 },
  };
}

function main() {
  let pattern;
  let options;
  try {
    ({ pattern, options } = parseArgs(process.argv.slice(2)));
  } catch (error) {
    if (error instanceof UsageError) return;
    throw error;
  }
  const text = options.text;

  let result;
  let report = null;
  try {
    result = search(pattern, text, {
      flags: options.flags,
      maxSteps: options.limit,
      trace: false,
    });
    if (options.analysis) report = analyze(pattern, options.flags, { stepBudget: 60000 });
  } catch (error) {
    if (error.name === 'RegexSyntaxError') {
      console.error(`${red('regex error')} ${error.message}`);
      console.error(dim(`  ${pattern}`));
      if (typeof error.index === 'number') console.error(dim(`  ${' '.repeat(error.index)}^`));
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          pattern,
          flags: options.flags,
          input: text,
          matched: result.matched,
          match: result.matched
            ? { start: result.start, end: result.end, text: result.text }
            : null,
          groups: result.groups,
          steps: result.steps,
          capped: result.capped,
          visits: Array.from(result.visits),
          attempts: result.attempts.length,
          complexity: report
            ? {
                verdict: report.verdict,
                exponent: Number(report.exponent.toFixed(2)),
                message: report.message,
                points: report.points,
                hints: report.hints,
              }
            : null,
        },
        null,
        2,
      ),
    );
    // Set the code instead of exiting: process.exit() can truncate a piped
    // stdout before it has been flushed, which would corrupt --json output.
    process.exitCode = options.ci && report && report.verdict === 'catastrophic' ? 2 : 0;
    return;
  }

  const rule = '─'.repeat(Math.max(52, Math.min(78, pattern.length + 24)));
  console.log('');
  console.log(`${bold('backtrack')} ${dim('· regex backtracking profiler')}`);
  console.log(dim(rule));
  console.log(`  ${dim('pattern')}  ${cyan('/' + pattern + '/' + options.flags)}`);

  const preview = text.length > 72 ? `${text.slice(0, 69).replace(/\n/g, '⏎')}…` : text.replace(/\n/g, '⏎');
  console.log(`  ${dim('input')}    ${JSON.stringify(preview)} ${dim(`(${commas(text.length)} chars)`)}`);

  if (result.matched) {
    console.log(
      `  ${dim('result')}   ${green('MATCH')} at [${result.start}, ${result.end}) → ${bold(JSON.stringify(result.text))}`,
    );
  } else {
    console.log(`  ${dim('result')}   ${red('NO MATCH')}`);
  }

  const stepText = result.capped
    ? `${commas(result.steps)} ${yellow('(step limit reached)')}`
    : commas(result.steps);
  console.log(`  ${dim('steps')}    ${stepText} across ${commas(result.attempts.length)} start position(s)`);

  if (text.length > 0) {
    console.log('');
    console.log(`  ${dim('backtracking heat')} ${dim('(visits per position, log scale)')}`);
    const heat = renderHeat(text, result.visits, 84);
    console.log(heat.textLine);
    console.log(COLOR ? `  ${magenta(heat.barLine.trimStart())}` : heat.barLine);
    if (heat.hottest.visits > 1) {
      console.log(
        dim(
          `  hottest: position ${heat.hottest.index} · ${commas(heat.hottest.visits)} visit${heat.hottest.visits === 1 ? '' : 's'}`,
        ),
      );
    }
  }

  if (result.groups.length) {
    console.log('');
    console.log(`  ${dim('captures')}`);
    for (const group of result.groups) {
      const label = group.name ? `${group.name} (#${group.index})` : `#${group.index}`;
      const value = group.matched ? JSON.stringify(group.text) : dim('unmatched');
      console.log(`    ${label.padEnd(16)} ${value}`);
    }
  }

  if (report) {
    console.log('');
    const tag =
      report.verdict === 'catastrophic'
        ? red(bold('CATASTROPHIC'))
        : report.verdict === 'risky'
          ? yellow('RISKY')
          : report.verdict === 'watch'
            ? yellow('WATCH')
            : green('LINEAR');
    const explosive = report.verdict === 'catastrophic' && report.worst?.capped;
    const growth = explosive
      ? '  exponential'
      : report.exponent
        ? `  ~n^${report.exponent.toFixed(1)}`
        : '';
    console.log(`  ${dim('complexity')}  ${tag}${growth}  ${dim(report.message)}`);

    if (report.points.length) {
      let maxSteps = 1;
      for (const point of report.points) maxSteps = Math.max(maxSteps, point.steps);
      for (const point of report.points) {
        const width = Math.max(1, Math.round((point.steps / maxSteps) * 24));
        const bar = '█'.repeat(width);
        const value = point.capped ? `${commas(point.steps)}+` : commas(point.steps);
        console.log(
          `    ${String(point.length).padStart(3)} chars  ${value.padStart(11)} steps  ${dim(bar)}`,
        );
      }
    }

    if (report.hints.length) {
      console.log('');
      for (const hint of report.hints) console.log(`  ${yellow('!')} ${hint.text}`);
    }
  }

  console.log('');
  process.exitCode = options.ci && report && report.verdict === 'catastrophic' ? 2 : 0;
}

main();
