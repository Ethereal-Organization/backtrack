/**
 * AST -> backtracking bytecode.
 *
 * A tiny instruction set, chosen so a single-threaded backtracking VM can run it
 * and report what it is doing at every step:
 *
 *   char c        consume c
 *   any           consume any character (optionally including newlines)
 *   class [...]   consume one character from a set
 *   split a, b    choice point: prefer `a`, remember `b`
 *   jmp target    unconditional jump
 *   save slot     record current position into a capture slot
 *   assert kind   zero-width check (^ $ \b \B)
 *   backref n     consume a previous capture
 *   match         done
 */

import { RegexSyntaxError, isWordChar } from './parse.js';

export const MAX_PROGRAM = 20000;

const SPACE_RE = /[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;

const PRESETS = {
  digit: (ch) => ch >= '0' && ch <= '9',
  word: (ch) => isWordChar(ch),
  space: (ch) => SPACE_RE.test(ch),
};

/**
 * Build a predicate for a character class. Case-insensitive matching tests the
 * original char plus both case folds, which mirrors how `[A-Z]` with /i behaves
 * for ASCII input without needing Unicode case tables.
 */
export function buildClassTest(node, caseInsensitive) {
  const tests = node.parts.map((part) => {
    if (part.kind === 'char') return (ch) => ch === part.ch;
    if (part.kind === 'range') return (ch) => ch >= part.from && ch <= part.to;
    if (part.name.startsWith('not')) {
      const baseName = part.name.slice(3);
      const base = PRESETS[baseName.charAt(0).toLowerCase() + baseName.slice(1)];
      if (!base) throw new Error(`unknown class preset: ${part.name}`);
      return (ch) => !base(ch);
    }
    return PRESETS[part.name];
  });

  const hit = (ch) => tests.some((test) => test(ch));

  if (!caseInsensitive) {
    return node.negated ? (ch) => !hit(ch) : (ch) => hit(ch);
  }
  return (ch) => {
    const matched = hit(ch) || hit(ch.toLowerCase()) || hit(ch.toUpperCase());
    return node.negated ? !matched : matched;
  };
}

/** Can this node match an empty string? Used to decide whether a loop needs
 * an explicit "did this iteration consume anything?" check. */
export function canMatchEmpty(node) {
  if (!node) return true;
  switch (node.type) {
    case 'empty':
    case 'assert':
      return true;
    case 'char':
    case 'any':
    case 'class':
      return false;
    case 'backref':
      return true; // unmatched groups match the empty string
    case 'group':
      return canMatchEmpty(node.node);
    case 'seq':
      return node.items.every(canMatchEmpty);
    case 'alt':
      return node.options.some(canMatchEmpty);
    case 'repeat':
      return node.min === 0 || canMatchEmpty(node.node);
    default:
      return true;
  }
}

/** Highest capture index used anywhere in the tree. Guards against a caller
 * compiling without the group count and having tracker slots collide with
 * capture slots. */
function maxGroupIndex(node) {
  if (!node) return 0;
  switch (node.type) {
    case 'group':
      return Math.max(node.index ?? 0, maxGroupIndex(node.node));
    case 'seq':
      return node.items.reduce((max, item) => Math.max(max, maxGroupIndex(item)), 0);
    case 'alt':
      return node.options.reduce((max, option) => Math.max(max, maxGroupIndex(option)), 0);
    case 'repeat':
      return maxGroupIndex(node.node);
    default:
      return 0;
  }
}

/** Capture group indices contained in a subtree, in ascending order. */
function collectGroups(node, out = []) {
  if (!node) return out;
  switch (node.type) {
    case 'group':
      if (node.index !== null) out.push(node.index);
      collectGroups(node.node, out);
      break;
    case 'seq':
      for (const item of node.items) collectGroups(item, out);
      break;
    case 'alt':
      for (const option of node.options) collectGroups(option, out);
      break;
    case 'repeat':
      collectGroups(node.node, out);
      break;
    default:
      break;
  }
  return out;
}

export function compile(ast, flags, groupCount = 0) {
  const prog = [];
  const groupSlots = 2 * (Math.max(groupCount, maxGroupIndex(ast)) + 1);
  const baseSlot = groupSlots;
  let extraSlots = 0;

  const emit = (instr) => {
    if (prog.length >= MAX_PROGRAM) {
      throw new RegexSyntaxError(
        `pattern compiles to more than ${MAX_PROGRAM} instructions`,
        0,
        '',
      );
    }
    prog.push(instr);
    return prog.length - 1;
  };

  function compileNode(node) {
    switch (node.type) {
      case 'empty':
        break;

      case 'seq':
        for (const item of node.items) compileNode(item);
        break;

      case 'alt': {
        const jumps = [];
        for (let k = 0; k < node.options.length; k++) {
          const isLast = k === node.options.length - 1;
          if (isLast) {
            compileNode(node.options[k]);
            break;
          }
          const splitIndex = emit({ op: 'split', body: 0, exit: 0, greedy: true, raw: '|' });
          compileNode(node.options[k]);
          jumps.push(emit({ op: 'jmp', target: 0, raw: '' }));
          prog[splitIndex].body = splitIndex + 1;
          prog[splitIndex].exit = prog.length;
        }
        const end = prog.length;
        for (const jump of jumps) prog[jump].target = end;
        break;
      }

      case 'char':
        emit({
          op: 'char',
          ch: flags.i ? node.ch.toLowerCase() : node.ch,
          ci: flags.i,
          raw: node.raw,
        });
        break;

      case 'any':
        emit({ op: 'any', dotAll: flags.s, raw: '.' });
        break;

      case 'class':
        emit({
          op: 'class',
          test: buildClassTest(node, flags.i),
          negated: node.negated,
          raw: node.raw,
        });
        break;

      case 'group':
        if (node.index !== null) emit({ op: 'save', slot: 2 * node.index, raw: '(' });
        compileNode(node.node);
        if (node.index !== null) emit({ op: 'save', slot: 2 * node.index + 1, raw: ')' });
        break;

      case 'repeat':
        compileRepeat(node);
        break;

      case 'assert':
        emit({ op: 'assert', kind: node.kind, multiline: flags.m, raw: node.raw });
        break;

      case 'backref':
        emit({ op: 'backref', index: node.index, ci: flags.i, raw: node.raw });
        break;

      default:
        throw new Error(`unknown AST node: ${node.type}`);
    }
  }

  /** Every repetition iteration starts with the groups inside its body cleared
   * (ECMA-262 RepeatMatcher), which is why the pattern `((a)|(b))*` on "ab"
   * leaves `(a)` unmatched even though it matched during the first iteration. */
  function emitIterationStart(body) {
    const cleared = collectGroups(body).map((index) => 2 * index).flatMap((slot) => [slot, slot + 1]);
    if (cleared.length) emit({ op: 'reset', slots: cleared, raw: '' });
  }

  function compileStar(body, greedy) {
    const splitIndex = emit({ op: 'split', body: 0, exit: 0, greedy, raw: greedy ? '*' : '*?' });
    const bodyStart = prog.length;
    emitIterationStart(body);

    // A loop whose body can match the empty string would spin forever. Mark the
    // position at iteration start; `progress` fails the iteration if the body
    // did not move it, so backtracking falls through to the loop's exit frame.
    // This must NOT be a global memo of visited positions: re-walking the same
    // position is exactly the exponential behaviour this tool exists to show.
    const emptyBody = canMatchEmpty(body);
    const slot = emptyBody ? baseSlot + extraSlots++ : -1;
    if (emptyBody) emit({ op: 'mark', slot, raw: '' });

    compileNode(body);

    if (emptyBody) emit({ op: 'progress', slot, raw: '' });
    emit({ op: 'jmp', target: splitIndex, raw: '' });

    const end = prog.length;
    prog[splitIndex].body = bodyStart;
    prog[splitIndex].exit = end;
  }

  function compileRepeat(node) {
    // Mandatory copies must succeed; the empty-iteration rule only kicks in once
    // the minimum has been satisfied, so these are left unguarded.
    for (let k = 0; k < node.min; k++) {
      emitIterationStart(node.node);
      compileNode(node.node);
    }

    if (node.max === Infinity) {
      compileStar(node.node, node.greedy);
      return;
    }

    // a{2,4} -> aa(a(a)?)? — a flat chain of optionals, all exits to the end.
    // Each optional copy is guarded: a body that matches the empty string is an
    // invalid iteration (ECMA-262 RepeatMatcher), so its captures are rolled
    // back and the chain exits. Without this, /(a?){0,2}/ on "a" reports ""
    // instead of "a", and /(a?)?/ reports "" instead of an unmatched group.
    const copies = [];
    const emptyBody = canMatchEmpty(node.node);

    for (let k = node.min; k < node.max; k++) {
      const splitIndex = emit({ op: 'split', body: 0, exit: 0, greedy: node.greedy, raw: '?' });
      const bodyStart = prog.length;
      emitIterationStart(node.node);
      const slot = emptyBody ? baseSlot + extraSlots++ : -1;
      if (emptyBody) emit({ op: 'mark', slot, raw: '' });
      compileNode(node.node);
      if (emptyBody) emit({ op: 'progress', slot, raw: '' });
      prog[splitIndex].body = bodyStart;
      copies.push(splitIndex);
    }

    const end = prog.length;
    for (const splitIndex of copies) prog[splitIndex].exit = end;
  }

  compileNode(ast);
  emit({ op: 'match', raw: '' });
  prog.extraSlots = extraSlots;
  prog.baseSlot = groupSlots;
  return prog;
}

function quote(text) {
  return JSON.stringify(text);
}

export function formatInstruction(instr) {
  switch (instr.op) {
    case 'char':
      return `char ${quote(instr.ch)}${instr.ci ? ' (i)' : ''}`;
    case 'any':
      return instr.dotAll ? 'any char (incl. \\n)' : 'any char';
    case 'class':
      return `class ${instr.raw || '?'}`;
    case 'split':
      return `split  ▸${instr.body}  else ${instr.exit}${instr.greedy ? '' : '  (lazy)'}`;
    case 'jmp':
      return `jmp    →${instr.target}`;
    case 'save':
      return `save   slot ${instr.slot}`;
    case 'assert':
      return `assert ${instr.kind}`;
    case 'backref':
      return `backref group ${instr.index}`;
    case 'mark':
      return `mark   slot ${instr.slot}`;
    case 'reset': {
      const groups = [...new Set(instr.slots.map((slot) => slot >>> 1))];
      return `reset  groups ${groups.join(',')}`;
    }
    case 'progress':
      return `progress slot ${instr.slot} (fail if no movement)`;
    case 'match':
      return 'MATCH';
    default:
      return instr.op;
  }
}

export function disassemble(prog) {
  return prog.map((instr, index) => ({
    index,
    op: instr.op,
    text: formatInstruction(instr),
  }));
}
