/**
 * Complexity analysis: is this pattern going to survive real input?
 *
 * Two independent signals:
 *
 *  1. Static — is there a quantifier nested inside an unbounded quantifier
 *     (`(a+)+`, `(a*)*`)? That shape is the classic exponential blow-up.
 *  2. Dynamic — actually run the pattern on longer and longer inputs built from
 *     characters the pattern cares about, count engine steps, and fit the growth
 *     curve: steps ≈ n^k. k≈1 means linear, k≈2 quadratic, k≥3 or hitting the
 *     step budget means it explodes.
 *
 * It is a heuristic, and it is reported as one. The heat map is the proof.
 */

import { parse } from './parse.js';
import { compile } from './compile.js';
import { run } from './vm.js';

const LENGTHS = [8, 12, 16, 20, 24];
const STEP_BUDGET = 60000;

const PRESET_SAMPLES = {
  digit: '7',
  notDigit: '!',
  word: 'a',
  notWord: '!',
  space: ' ',
  notSpace: 'a',
};

function sampleChar(part) {
  if (part.kind === 'char') return part.ch;
  if (part.kind === 'range') return part.from;
  return PRESET_SAMPLES[part.name] ?? 'a';
}

/** Characters the pattern is built around — the ones worth pumping. */
export function pickPumps(ast) {
  const found = new Set();

  (function walk(node) {
    if (!node) return;
    switch (node.type) {
      case 'char':
        found.add(node.ch);
        break;
      case 'class':
        for (const part of node.parts) found.add(sampleChar(part));
        break;
      case 'seq':
        node.items.forEach(walk);
        break;
      case 'alt':
        node.options.forEach(walk);
        break;
      case 'group':
      case 'repeat':
        walk(node.node);
        break;
      default:
        break;
    }
  })(ast);

  const candidates = [...found].filter((ch) => {
    if (typeof ch !== 'string' || ch.length !== 1) return false;
    return ch.trim() !== '' || ch === ' ';
  });

  // Keep the deterministic, interesting ones first.
  const ordered = candidates.filter((ch) => /[A-Za-z0-9_ ]/.test(ch));
  const extra = candidates.filter((ch) => !/[A-Za-z0-9_ ]/.test(ch));
  const pumps = [...new Set([...ordered, ...extra, 'a', '!'])];

  return pumps.slice(0, 3);
}

function fitExponent(points) {
  const usable = points.filter((point) => !point.capped && point.steps >= 20);
  if (usable.length < 2) return 0;
  const xs = usable.map((point) => Math.log(point.length));
  const ys = usable.map((point) => Math.log(point.steps));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < xs.length; i++) {
    numerator += (xs[i] - mx) * (ys[i] - my);
    denominator += (xs[i] - mx) ** 2;
  }
  if (denominator === 0) return 0;
  return Math.max(0, numerator / denominator);
}

export function staticHints(ast) {
  const hints = [];

  function hasUnboundedRepeat(node) {
    if (!node) return false;
    switch (node.type) {
      case 'repeat':
        return node.max === Infinity || hasUnboundedRepeat(node.node);
      case 'seq':
        return node.items.some(hasUnboundedRepeat);
      case 'alt':
        return node.options.some(hasUnboundedRepeat);
      case 'group':
        return hasUnboundedRepeat(node.node);
      default:
        return false;
    }
  }

  (function walk(node) {
    if (!node) return;
    switch (node.type) {
      case 'repeat':
        if (node.max === Infinity && hasUnboundedRepeat(node.node)) {
          hints.push({
            kind: 'nested-repeat',
            text: `nested unbounded quantifier ${node.raw ?? ''} — every extra matching character can multiply the work`,
          });
        }
        walk(node.node);
        break;
      case 'seq':
        node.items.forEach(walk);
        break;
      case 'alt':
        node.options.forEach(walk);
        break;
      case 'group':
        walk(node.node);
        break;
      default:
        break;
    }
  })(ast);

  return hints;
}

function verdictFor(candidate) {
  if (candidate.capped) return 'catastrophic';
  if (candidate.exponent >= 2.5) return 'catastrophic';
  if (candidate.exponent >= 1.6) return 'risky';
  if (candidate.exponent >= 1.2) return 'watch';
  return 'linear';
}

const RANK = { linear: 0, watch: 1, risky: 2, catastrophic: 3 };

const MESSAGES = {
  linear: 'work grows roughly with input length — safe to point at untrusted text',
  watch: 'slightly super-linear: fine now, but it will get slower on long inputs',
  risky: 'roughly quadratic — a few hundred characters can already stall the event loop',
  catastrophic: 'exponential blow-up — a short input can hang the process (ReDoS)',
};

export function analyze(pattern, flags = '', options = {}) {
  const parsed = parse(pattern, flags);
  const prog = compile(parsed.ast, parsed.flags, parsed.groupCount);
  const hints = staticHints(parsed.ast);
  const pumps = pickPumps(parsed.ast);
  const stepBudget = options.stepBudget ?? STEP_BUDGET;
  const lengths = options.lengths ?? LENGTHS;

  let best = null;
  const tested = [];

  for (const pump of pumps) {
    const points = [];
    let capped = false;
    for (const length of lengths) {
      const input = pump.repeat(length) + '!';
      const result = run(prog, input, {
        start: 0,
        maxSteps: stepBudget,
        groupCount: parsed.groupCount,
      });
      points.push({ length: input.length, steps: result.steps, capped: result.capped });
      if (result.capped) {
        capped = true;
        break;
      }
    }

    const candidate = { pump, points, capped, exponent: fitExponent(points) };
    candidate.verdict = verdictFor(candidate);
    candidate.message = MESSAGES[candidate.verdict];
    tested.push(candidate);

    if (!best || RANK[candidate.verdict] > RANK[best.verdict]) best = candidate;
    else if (
      best &&
      RANK[candidate.verdict] === RANK[best.verdict] &&
      candidate.exponent > best.exponent
    ) {
      best = candidate;
    }
  }

  const verdict = best ? best.verdict : 'linear';
  return {
    verdict,
    exponent: best ? best.exponent : 0,
    message: MESSAGES[verdict],
    hints,
    pumps,
    tested: tested.map((candidate) => ({
      pump: candidate.pump,
      verdict: candidate.verdict,
      exponent: Number(candidate.exponent.toFixed(2)),
      capped: candidate.capped,
      points: candidate.points,
    })),
    points: best ? best.points : [],
    worst: best,
  };
}
