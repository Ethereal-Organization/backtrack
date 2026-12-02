/**
 * A hand-written parser for JavaScript-flavoured regular expressions.
 *
 * The AST it produces is the input to `compile.js`, which turns it into a small
 * backtracking bytecode. Nothing here (or anywhere else in `engine/`) calls the
 * native `RegExp` for matching: we need every individual step of the walk, and
 * the engine has to be inspectable.
 *
 * Supported: literals, `.`, character classes (ranges, negation, `\d \w \s` and
 * their negations), groups (capturing, non-capturing, named), alternation,
 * greedy/lazy quantifiers `* + ? {n} {n,} {n,m}`, anchors `^ $`, word boundaries
 * `\b \B`, backreferences `\1` and `\k<name>`, escapes `\n \r \t \f \v \0 \xHH
 * \uHHHH \u{...} \cX`.
 *
 * Not supported (yet): lookahead/lookbehind, possessive quantifiers, `\p{...}`
 * property escapes. Those throw a RegexSyntaxError with the offset, instead of
 * silently producing a wrong answer.
 */

export const SUPPORTED_FLAGS = 'dgimsuvy';

export class RegexSyntaxError extends Error {
  constructor(message, index, source) {
    super(`${message} at index ${index}`);
    this.name = 'RegexSyntaxError';
    this.index = index;
    this.source = source;
  }
}

export function isWordChar(ch) {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

/**
 * @param {string} source regex source, without the surrounding slashes
 * @param {string} flags  subset of `dgimsuvy`; g/y/d are accepted and ignored
 * @returns {{ast: object, flags: {i: boolean, m: boolean, s: boolean, unicode: boolean}, groupCount: number, groupNames: (string|null)[]}}
 */
export function parse(source, flags = '') {
  if (typeof source !== 'string') throw new TypeError('pattern must be a string');
  if (typeof flags !== 'string') throw new TypeError('flags must be a string');
  for (const ch of flags) {
    if (!SUPPORTED_FLAGS.includes(ch)) {
      throw new RegexSyntaxError(`unknown flag "${ch}"`, 0, source);
    }
  }

  const flagSet = {
    i: flags.includes('i'),
    m: flags.includes('m'),
    s: flags.includes('s'),
    unicode: flags.includes('u') || flags.includes('v'),
  };

  let pos = 0;
  let groupCount = 0;
  const groupNames = [null];
  const names = new Map();

  const fail = (message, at = pos) => {
    throw new RegexSyntaxError(message, at, source);
  };
  const peek = (offset = 0) => source[pos + offset];
  const eat = () => source[pos++];
  const eof = () => pos >= source.length;

  function parsePattern() {
    const node = parseAlternation();
    if (!eof()) fail(`unexpected "${peek()}"`);
    return node;
  }

  function parseAlternation() {
    const options = [parseSequence()];
    while (!eof() && peek() === '|') {
      pos++;
      options.push(parseSequence());
    }
    return options.length === 1 ? options[0] : { type: 'alt', options };
  }

  function parseSequence() {
    const items = [];
    while (!eof() && peek() !== '|' && peek() !== ')') {
      items.push(parseQuantified());
    }
    if (items.length === 0) return { type: 'empty' };
    if (items.length === 1) return items[0];
    return { type: 'seq', items };
  }

  function parseQuantified() {
    const atom = parseAtom();
    const quantifier = parseQuantifier();
    if (!quantifier) return atom;
    if (atom.type === 'assert') fail('quantifier cannot follow an assertion', pos);
    return {
      type: 'repeat',
      min: quantifier.min,
      max: quantifier.max,
      greedy: quantifier.greedy,
      node: atom,
      raw: atom.raw + quantifier.raw,
    };
  }

  function parseQuantifier() {
    if (eof()) return null;
    const start = pos;
    const ch = peek();
    let min;
    let max;

    if (ch === '*') {
      pos++;
      min = 0;
      max = Infinity;
    } else if (ch === '+') {
      pos++;
      min = 1;
      max = Infinity;
    } else if (ch === '?') {
      pos++;
      min = 0;
      max = 1;
    } else if (ch === '{') {
      const match = /^\{(\d+)(,(\d*)?)?\}/.exec(source.slice(pos));
      if (!match) return null;
      pos += match[0].length;
      min = Number(match[1]);
      if (match[2] === undefined) max = min;
      else if (match[3] === undefined || match[3] === '') max = Infinity;
      else max = Number(match[3]);
      if (max < min) fail('numbers out of order in {} quantifier', start);
    } else {
      return null;
    }

    let greedy = true;
    if (!eof() && peek() === '?') {
      pos++;
      greedy = false;
    } else if (!eof() && peek() === '+') {
      fail('possessive quantifiers are not supported yet');
    }
    return { min, max, greedy, raw: source.slice(start, pos) };
  }

  function parseAtom() {
    const start = pos;
    if (peek() === '\\') {
      return parseEscape(start, false);
    }
    const ch = eat();
    switch (ch) {
      case '|':
      case ')':
        return fail(`unexpected "${ch}"`, start);
      case '^':
        return { type: 'assert', kind: 'bol', raw: '^' };
      case '$':
        return { type: 'assert', kind: 'eol', raw: '$' };
      case '.':
        return { type: 'any', raw: '.' };
      case '(':
        return parseGroup(start);
      case '[':
        return parseClass(start);
      case '*':
      case '+':
      case '?':
        return fail('nothing to repeat', start);
      default:
        return { type: 'char', ch, raw: ch };
    }
  }

  function parseGroup(start) {
    let index = null;
    let name = null;

    if (peek() === '?') {
      const next = peek(1);
      if (next === ':') {
        pos += 2;
      } else if (next === '<') {
        if (peek(2) === '=' || peek(2) === '!') fail('lookbehind is not supported yet', start);
        pos += 2;
        const nameStart = pos;
        while (!eof() && peek() !== '>') pos++;
        if (eof()) fail('unterminated group name', nameStart);
        name = source.slice(nameStart, pos);
        pos++; // '>'
        if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
          fail(`invalid group name "${name}"`, nameStart);
        }
        index = ++groupCount;
        if (names.has(name)) fail(`duplicate group name "${name}"`, nameStart);
        names.set(name, index);
        groupNames[index] = name;
      } else if (next === '=' || next === '!') {
        fail('lookahead is not supported yet', start);
      } else {
        fail(`invalid group syntax "(?${next ?? ''}"`, start);
      }
    } else {
      index = ++groupCount;
      groupNames[index] = null;
    }

    const node = parseAlternation();
    if (eof()) fail('unterminated group', start);
    if (eat() !== ')') fail('unterminated group', start);
    return { type: 'group', index, name, node, raw: source.slice(start, pos) };
  }

  function parseClass(start) {
    const negated = peek() === '^';
    if (negated) pos++;
    const parts = [];
    let first = true;

    for (;;) {
      if (eof()) fail('unterminated character class', start);
      if (peek() === ']') {
        // `[]` matches nothing and `[^]` matches everything — both are legal JS.
        pos++;
        break;
      }
      first = false;

      let ch;
      if (peek() === '\\') {
        const escaped = parseEscape(pos, true);
        if (escaped.type === 'class') {
          parts.push(...escaped.parts);
          continue;
        }
        if (escaped.type !== 'char') fail('invalid character class', pos);
        ch = escaped.ch;
      } else {
        ch = eat();
      }

      const hasRange = peek() === '-' && peek(1) !== ']' && peek(1) !== undefined;
      if (hasRange) {
        pos++; // '-'
        let hi;
        if (peek() === '\\') {
          const escaped = parseEscape(pos, true);
          if (escaped.type !== 'char') fail('invalid range end', pos);
          hi = escaped.ch;
        } else {
          hi = eat();
        }
        if (hi < ch) fail('range out of order in character class', start);
        parts.push({ kind: 'range', from: ch, to: hi });
      } else {
        parts.push({ kind: 'char', ch });
      }
    }

    if (first && parts.length === 0 && negated) {
      // `[^]` — only reachable via the `]` branch above.
    }
    return { type: 'class', negated, parts, raw: source.slice(start, pos) };
  }

  function preset(name, raw) {
    return { type: 'class', negated: false, parts: [{ kind: 'preset', name }], raw };
  }

  function parseEscape(start, inClass) {
    pos++; // backslash
    if (eof()) fail('trailing backslash', start);
    const ch = eat();
    const raw = '\\' + ch;

    switch (ch) {
      case 'd':
        return preset('digit', raw);
      case 'D':
        return preset('notDigit', raw);
      case 'w':
        return preset('word', raw);
      case 'W':
        return preset('notWord', raw);
      case 's':
        return preset('space', raw);
      case 'S':
        return preset('notSpace', raw);
      case 'b':
        if (inClass) return { type: 'char', ch: '\b', raw };
        return { type: 'assert', kind: 'wordb', raw };
      case 'B':
        if (inClass) fail('\\B is not valid inside a character class', start);
        return { type: 'assert', kind: 'nwordb', raw };
      case 'n':
        return { type: 'char', ch: '\n', raw };
      case 'r':
        return { type: 'char', ch: '\r', raw };
      case 't':
        return { type: 'char', ch: '\t', raw };
      case 'f':
        return { type: 'char', ch: '\f', raw };
      case 'v':
        return { type: 'char', ch: '\v', raw };
      case '0':
        if (/[0-9]/.test(peek() ?? '')) fail('octal escapes are not supported', start);
        return { type: 'char', ch: '\0', raw };
      case 'x': {
        const hex = source.slice(pos, pos + 2);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail('invalid \\x escape', start);
        pos += 2;
        return { type: 'char', ch: String.fromCharCode(parseInt(hex, 16)), raw: raw + hex };
      }
      case 'u': {
        if (peek() === '{' && !flagSet.unicode) {
          // Without /u, `\u{2}` is the identity escape `u` followed by a
          // quantifier, not a code point escape. Match native behaviour.
          return { type: 'char', ch: 'u', raw };
        }
        if (peek() === '{') {
          const close = source.indexOf('}', pos);
          if (close < 0) fail('invalid \\u escape', start);
          const hex = source.slice(pos + 1, close);
          if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) fail('invalid \\u escape', start);
          pos = close + 1;
          return { type: 'char', ch: String.fromCodePoint(parseInt(hex, 16)), raw: source.slice(start, pos) };
        }
        const hex = source.slice(pos, pos + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('invalid \\u escape', start);
        pos += 4;
        return { type: 'char', ch: String.fromCharCode(parseInt(hex, 16)), raw: raw + hex };
      }
      case 'c': {
        const letter = eat();
        if (!letter || !/[A-Za-z]/.test(letter)) fail('invalid \\c escape', start);
        return {
          type: 'char',
          ch: String.fromCharCode(letter.toUpperCase().charCodeAt(0) - 64),
          raw: raw + letter,
        };
      }
      case 'k': {
        if (peek() !== '<') fail('invalid \\k escape', start);
        const close = source.indexOf('>', pos);
        if (close < 0) fail('unterminated named backreference', start);
        const name = source.slice(pos + 1, close);
        pos = close + 1;
        const index = names.get(name);
        if (index === undefined) fail(`unknown group name "${name}"`, start);
        return { type: 'backref', index, name, raw: `\\k<${name}>` };
      }
      default: {
        if ((ch === 'p' || ch === 'P') && flagSet.unicode) {
          fail('\\p{...} property escapes are not supported yet', start);
        }
        if (/[1-9]/.test(ch)) {
          let digits = ch;
          while (/[0-9]/.test(peek() ?? '')) digits += eat();
          const index = Number(digits);
          if (index > groupCount) {
            fail(`backreference \\${digits} refers to a group that does not exist yet`, start);
          }
          return { type: 'backref', index, raw: '\\' + digits };
        }
        // Identity escape: `\.`, `\-`, `\/`, `\{` ... all mean the literal char.
        return { type: 'char', ch, raw };
      }
    }
  }

  const ast = parsePattern();
  return { ast, flags: flagSet, groupCount, groupNames, source };
}
