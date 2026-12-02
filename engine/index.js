/**
 * Public API.
 *
 *   import { search, analyze, explain } from 'backtrack-regex';
 *
 *   const result = search('(a+)+$', 'aaaa!', { trace: true });
 *   result.matched;   // false
 *   result.steps;     // how much work the engine did
 *   result.visits;    // per-position visit counts (the backtracking heat map)
 *
 * `search` never touches the native RegExp object — see engine/vm.js.
 */

import { parse, RegexSyntaxError } from './parse.js';
import { compile, disassemble } from './compile.js';
import { run, search as vmSearch, DEFAULT_MAX_STEPS } from './vm.js';

export { parse, compile, run, disassemble, RegexSyntaxError, DEFAULT_MAX_STEPS };
export { explain } from './explain.js';
export { analyze } from './redos.js';

export function prepare(pattern, flags = '') {
  const parsed = parse(pattern, flags);
  const prog = compile(parsed.ast, parsed.flags, parsed.groupCount);
  return { parsed, prog };
}

export function groupsFrom(saves, input, groupCount, groupNames) {
  const groups = [];
  for (let index = 1; index <= groupCount; index++) {
    const from = saves ? saves[2 * index] : -1;
    const to = saves ? saves[2 * index + 1] : -1;
    const matched = from >= 0 && to >= 0;
    groups.push({
      index,
      name: groupNames[index] ?? null,
      matched,
      start: matched ? from : -1,
      end: matched ? to : -1,
      text: matched ? input.slice(from, to) : null,
    });
  }
  return groups;
}

export function search(pattern, input, options = {}) {
  const flags = options.flags ?? '';
  const traceLimit = options.traceLimit ?? 20000;
  const { parsed, prog } = prepare(pattern, flags);

  const result = vmSearch(prog, input, {
    maxSteps: options.maxSteps ?? DEFAULT_MAX_STEPS,
    groupCount: parsed.groupCount,
    trace: Boolean(options.trace),
    traceLimit,
    saveSnapshots: options.saveSnapshots ?? false,
  });

  const groups = result.matched
    ? groupsFrom(result.saves, input, parsed.groupCount, parsed.groupNames)
    : groupsFrom(null, input, parsed.groupCount, parsed.groupNames);

  return {
    pattern,
    flags,
    input,
    length: input.length,
    matched: result.matched,
    start: result.start,
    end: result.end,
    text: result.matched ? input.slice(result.start, result.end) : null,
    groups,
    groupCount: parsed.groupCount,
    groupNames: parsed.groupNames,
    steps: result.steps,
    capped: result.capped,
    attempts: result.attempts,
    visits: result.visits,
    trace: result.trace,
    traceTruncated: Boolean(result.trace && result.trace.length >= traceLimit),
    program: disassemble(prog),
    ast: parsed.ast,
    parsedFlags: parsed.flags,
  };
}

export function test(pattern, input, flags = '') {
  return search(pattern, input, { flags }).matched;
}
