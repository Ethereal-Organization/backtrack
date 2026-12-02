/**
 * Turn the AST into plain English, one line per node, for the "what it's doing"
 * panel and the CLI.
 *
 * This is a *reading* of the pattern, not a proof: it describes structure, not
 * which strings the pattern accepts.
 */

function amount(min, max) {
  if (max === Infinity) {
    if (min === 0) return 'zero or more';
    if (min === 1) return 'one or more';
    return `${min} or more`;
  }
  if (min === max) return min === 1 ? 'exactly once' : `exactly ${min}`;
  if (min === 0 && max === 1) return 'optional';
  return `${min} to ${max}`;
}

function describeChar(ch) {
  const named = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\f': '\\f', '\v': '\\v', '\0': '\\0', '\b': '\\b' };
  if (named[ch]) return named[ch];
  if (ch === ' ') return 'space';
  return JSON.stringify(ch);
}

function describeNode(node) {
  switch (node.type) {
    case 'char':
      return `the literal ${describeChar(node.ch)}`;
    case 'any':
      return 'any character';
    case 'class': {
      const raw = node.raw ?? '';
      return node.negated ? `one character that is not in ${raw}` : `one character from ${raw}`;
    }
    case 'assert':
      switch (node.kind) {
        case 'bol':
          return 'the start of the input';
        case 'eol':
          return 'the end of the input';
        case 'wordb':
          return 'a word boundary';
        case 'nwordb':
          return 'a position that is not a word boundary';
        default:
          return node.kind;
      }
    case 'backref':
      return `the same text that group ${node.index} captured`;
    case 'repeat':
      return `repeat ${amount(node.min, node.max)} (${node.greedy ? 'greedy' : 'lazy'})`;
    case 'group':
      if (node.name) return `named group "${node.name}" (#${node.index})`;
      if (node.index === null) return 'non-capturing group';
      return `capturing group #${node.index}`;
    case 'alt':
      return `one of ${node.options.length} alternatives`;
    case 'seq':
      return 'in this order';
    case 'empty':
      return 'nothing';
    default:
      return node.type;
  }
}

/**
 * @returns {{depth: number, text: string, tone: string}[]}
 */
export function explain(ast) {
  const lines = [];
  const push = (depth, text, tone = 'node') => lines.push({ depth, text, tone });

  function walk(node, depth) {
    switch (node.type) {
      case 'seq':
        for (const item of node.items) walk(item, depth);
        return;
      case 'group':
        push(depth, describeNode(node), 'branch');
        walk(node.node, depth + 1);
        return;
      case 'repeat':
        push(depth, describeNode(node), 'repeat');
        walk(node.node, depth + 1);
        return;
      case 'alt':
        push(depth, describeNode(node), 'branch');
        node.options.forEach((option, index) => {
          push(depth + 1, `alternative ${index + 1}`, 'alt');
          walk(option, depth + 2);
        });
        return;
      default:
        push(depth, describeNode(node), 'node');
    }
  }

  walk(ast, 0);
  return lines;
}
