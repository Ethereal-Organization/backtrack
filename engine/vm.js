/**
 * The backtracking virtual machine.
 *
 * The point of this file is not speed — it is *observability*. Every instruction
 * is executed in a loop with an explicit choice-point stack, so the VM can
 * report, for any step, where it is in the program, where it is in the input,
 * how deep the choice stack is, and which characters it keeps re-testing.
 *
 * That last number is the whole product: a hot position in `visits` is the
 * difference between "my regex is broken" and "my regex is exponential".
 */

import { isWordChar } from './parse.js';

export const DEFAULT_MAX_STEPS = 250000;

/**
 * Run one match attempt starting at `start`.
 *
 * @returns {{matched: boolean, steps: number, capped: boolean, start: number,
 *            end: number, saves: number[]|null, trace: object[]|null,
 *            visits: Uint32Array|null, depth: number}}
 */
export function run(prog, input, options = {}) {
  const start = options.start ?? 0;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const groupCount = options.groupCount ?? 0;
  const traceSink = options.trace ? (options.traceSink ?? []) : null;
  const traceLimit = options.traceLimit ?? 20000;
  const saveSnapshots = options.saveSnapshots ?? false;
  const visits = options.visits ?? null;

  const n = input.length;
  // Tracker slots live above the capture slots. `baseSlot` comes from compile(),
  // so a caller that compiles without a group count cannot make them overlap.
  const groupSlots = 2 * (groupCount + 1);
  const slotCount = Math.max(groupSlots, prog.baseSlot ?? 0) + (prog.extraSlots ?? 0);
  const saves = new Int32Array(slotCount).fill(-1);
  saves[0] = start;

  let ip = 0;
  let sp = start;
  let steps = 0;
  let capped = false;
  let depth = 0;
  const stack = [];

  function record(kind, extra) {
    if (!traceSink || traceSink.length >= traceLimit) return;
    const step = { i: traceSink.length, ip, sp, op: prog[ip] ? prog[ip].op : '?', kind };
    if (extra) Object.assign(step, extra);
    if (saveSnapshots) step.saves = Array.from(saves);
    traceSink.push(step);
  }

  function finish(matched) {
    return {
      matched,
      steps,
      capped,
      start,
      end: matched ? saves[1] : -1,
      saves: matched ? Array.from(saves) : null,
      trace: traceSink,
      visits,
      depth: stack.length,
    };
  }

  function backtrack() {
    if (stack.length === 0) return false;
    const frame = stack.pop();
    ip = frame.ip;
    sp = frame.sp;
    for (let k = 0; k < slotCount; k++) saves[k] = frame.saves[k];
    depth = stack.length;
    record('backtrack');
    return true;
  }

  for (;;) {
    if (steps >= maxSteps) {
      capped = true;
      break;
    }
    const instr = prog[ip];
    if (!instr) {
      capped = true;
      break;
    }
    steps++;

    switch (instr.op) {
      case 'char': {
        const ch = input[sp];
        const ok = ch !== undefined && (instr.ci ? ch.toLowerCase() === instr.ch : ch === instr.ch);
        if (visits) visits[Math.min(sp, n)]++;
        if (ok) {
          record('consume', { ch });
          sp++;
          ip++;
        } else {
          record('fail', { ch });
          if (!backtrack()) return finish(false);
        }
        break;
      }

      case 'any': {
        const ch = input[sp];
        const ok = ch !== undefined && (instr.dotAll || ch !== '\n');
        if (visits) visits[Math.min(sp, n)]++;
        if (ok) {
          record('consume', { ch });
          sp++;
          ip++;
        } else {
          record('fail', { ch });
          if (!backtrack()) return finish(false);
        }
        break;
      }

      case 'class': {
        const ch = input[sp];
        const ok = ch !== undefined && instr.test(ch);
        if (visits) visits[Math.min(sp, n)]++;
        if (ok) {
          record('consume', { ch });
          sp++;
          ip++;
        } else {
          record('fail', { ch });
          if (!backtrack()) return finish(false);
        }
        break;
      }

      case 'assert': {
        let ok;
        if (instr.kind === 'bol') {
          ok = sp === 0 || (instr.multiline && input[sp - 1] === '\n');
        } else if (instr.kind === 'eol') {
          ok = sp === n || (instr.multiline && input[sp] === '\n');
        } else {
          const before = sp > 0 ? isWordChar(input[sp - 1]) : false;
          const after = sp < n ? isWordChar(input[sp]) : false;
          ok = instr.kind === 'wordb' ? before !== after : before === after;
        }
        if (visits) visits[Math.min(sp, n)]++;
        if (ok) {
          record('assert-ok');
          ip++;
        } else {
          record('fail');
          if (!backtrack()) return finish(false);
        }
        break;
      }

      case 'save': {
        // Undo on backtracking comes from the frame's snapshot, so no bookkeeping here.
        saves[instr.slot] = sp;
        record('save', { slot: instr.slot, pos: sp });
        ip++;
        break;
      }

      case 'split': {
        if (instr.greedy) {
          stack.push({ ip: instr.exit, sp, saves: saves.slice() });
          depth = stack.length;
          record('split', { target: instr.body, depth });
          ip = instr.body;
        } else {
          stack.push({ ip: instr.body, sp, saves: saves.slice() });
          depth = stack.length;
          record('split', { target: instr.exit, depth });
          ip = instr.exit;
        }
        break;
      }

      case 'mark': {
        saves[instr.slot] = sp;
        record('mark', { slot: instr.slot });
        ip++;
        break;
      }

      case 'reset': {
        // New repetition iteration: its groups start out unmatched.
        for (const slot of instr.slots) saves[slot] = -1;
        record('reset', { slots: instr.slots });
        ip++;
        break;
      }

      case 'progress': {
        if (sp === saves[instr.slot]) {
          // A zero-width iteration is a *failed branch* once the minimum is met
          // (ECMA-262 RepeatMatcher), not an exit: failing here lets backtracking
          // try the body's other alternatives before it reaches the loop's own
          // exit frame, whose capture snapshot predates the iteration. That is
          // what makes /(a??)*(b?)/ match "a" instead of "".
          record('progress', { stalled: true });
          if (!backtrack()) return finish(false);
        } else {
          record('progress', { stalled: false });
          ip++;
        }
        break;
      }

      case 'jmp':
        record('jmp', { target: instr.target });
        ip = instr.target;
        break;

      case 'backref': {
        const from = saves[2 * instr.index];
        const to = saves[2 * instr.index + 1];
        const length = from >= 0 && to >= 0 ? to - from : 0;
        const captured = length > 0 ? input.slice(from, to) : '';
        const candidate = input.slice(sp, sp + length);
        const ok =
          length === 0 ||
          (instr.ci ? candidate.toLowerCase() === captured.toLowerCase() : candidate === captured);
        if (visits) visits[Math.min(sp, n)]++;
        if (ok) {
          record('backref', { text: captured });
          sp += length;
          ip++;
        } else {
          record('fail', { text: captured });
          if (!backtrack()) return finish(false);
        }
        break;
      }

      case 'match': {
        saves[1] = sp;
        record('match');
        return finish(true);
      }

      default:
        throw new Error(`unknown instruction: ${instr.op}`);
    }
  }

  return finish(false);
}

/**
 * Leftmost-first search, exactly like `RegExp.prototype.exec` without /g:
 * try every start position until one matches.
 */
export function search(prog, input, options = {}) {
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const groupCount = options.groupCount ?? 0;
  const visits = options.visits ?? new Uint32Array(input.length + 1);
  const traceSink = options.trace ? (options.traceSink ?? []) : null;
  const traceLimit = options.traceLimit ?? 20000;
  const saveSnapshots = options.saveSnapshots ?? false;

  let steps = 0;
  let capped = false;
  let matched = null;
  const attempts = [];

  for (let start = 0; start <= input.length; start++) {
    const remaining = maxSteps - steps;
    if (remaining <= 0) {
      capped = true;
      break;
    }
    const result = run(prog, input, {
      start,
      maxSteps: remaining,
      groupCount,
      visits,
      trace: Boolean(traceSink),
      traceSink,
      traceLimit,
      saveSnapshots,
    });
    attempts.push({ start, steps: result.steps, matched: result.matched, capped: result.capped });
    steps += result.steps;
    if (result.matched) {
      matched = result;
      break;
    }
    if (result.capped) {
      capped = true;
      break;
    }
  }

  return {
    matched: Boolean(matched && matched.matched),
    start: matched ? matched.start : -1,
    end: matched ? matched.end : -1,
    saves: matched ? matched.saves : null,
    steps,
    capped,
    attempts,
    visits: matched ? matched.visits : visits,
    trace: traceSink,
  };
}
