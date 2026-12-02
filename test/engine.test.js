import test from 'node:test';
import assert from 'node:assert/strict';
import { search, parse, explain, RegexSyntaxError } from '../engine/index.js';

/**
 * Differential corpus: for every case the engine must agree with V8's RegExp on
 * match/no-match, match offset, matched text and every capture group.
 */
const corpus = [
  ['a', 'banana'],
  ['an', 'banana'],
  ['a+', 'caaab'],
  ['a+?', 'caaab'],
  ['a*', 'bbb'],
  ['(a|b)+', 'xxabba'],
  ['(ab|a)(b?)', 'ab'],
  ['^\\s*(\\w+)', '   hello world'],
  ['a{2,4}', 'aaaaa'],
  ['a{2,}', 'aaaaa'],
  ['a{0}', 'a'],
  ['(ab){1,2}c', 'ababc'],
  ['[a-c]+', 'xxbcaz'],
  ['[^a-c]+', 'abcxyz'],
  ['\\bfoo\\b', 'a foo b'],
  ['\\Boo\\B', 'food'],
  ['(\\d+)-(\\d+)', 'tel 12-34'],
  ['a.*?b', 'axxbxxb'],
  ['a.*b', 'axxbxxb'],
  ['(a)(b)?c', 'ac'],
  ['\\w+@\\w+\\.\\w+', 'mail me@example.com now'],
  ['(a+)+b', 'aaab'],
  ['(a+)(b+)', 'aabbb'],
  ['x?y?z?', ''],
  ['(?:ab)+', 'ababab'],
  ['(?<word>\\w+)\\s+\\k<word>', 'hey hey there'],
  ['(\\w+) \\1', 'the the cat'],
  ['[\\d\\s]+', 'a 12 34 b'],
  ['\\D+', '123abc456'],
  ['.', 'x'],
  ['^$', ''],
  ['^$', 'x'],
  ['(a|ab)(c|bcd)(d*)', 'abcd'],
  ['a|b|c', 'zzc'],
  ['(a*)*b', 'aaab'],
  ['[A-Z][a-z]+', 'Hello World'],
  ['colou?r', 'color colour'],
  ['\\$\\d+\\.\\d{2}', 'cost $9.99'],
  ['(?:x|y){2,3}', 'yxyx'],
  ['[.]', 'a.b'],
  ['\\x41\\u0042', 'AB'],
  ['[^]', 'q'],
  ['[]', 'q'],
  ['(?:)', 'x'],
  ['(|a)b', 'ab'],
  ['\\s+$', 'abc   '],
  ['(?:a?){3}', 'aa'],
  ['(red|green|blue)', 'a green thing'],
  ['^(?<year>\\d{4})-(?<month>\\d{2})$', '2026-12'],
];

for (const [pattern, text] of corpus) {
  test(`agrees with native /${pattern}/ on ${JSON.stringify(text)}`, () => {
    const expected = new RegExp(pattern).exec(text);
    const actual = search(pattern, text, { maxSteps: 400000 });

    if (expected === null) {
      assert.equal(actual.matched, false, 'engine should not match');
      assert.equal(actual.start, -1);
      return;
    }

    assert.equal(actual.matched, true, 'engine should match');
    assert.equal(actual.start, expected.index, 'match offset');
    assert.equal(actual.text, expected[0], 'matched text');
    assert.equal(actual.groups.length, expected.length - 1, 'group count');
    for (let group = 1; group < expected.length; group++) {
      assert.equal(
        actual.groups[group - 1].text,
        expected[group] ?? null,
        `capture group ${group}`,
      );
    }
  });
}

const flagged = [
  ['^(\\w+)$', 'Hello', 'i'],
  ['^b', 'a\nb', 'm'],
  ['a.b', 'a\nb', 's'],
  ['^HELLO$', 'hello', 'i'],
];

for (const [pattern, text, flags] of flagged) {
  test(`agrees with native /${pattern}/${flags}`, () => {
    const expected = new RegExp(pattern, flags).exec(text);
    const actual = search(pattern, text, { flags });
    assert.equal(actual.matched, expected !== null);
    if (expected) {
      assert.equal(actual.start, expected.index);
      assert.equal(actual.text, expected[0]);
    }
  });
}

test('records a trace that reaches a match', () => {
  const result = search('ab', 'xxab', { trace: true, saveSnapshots: true });
  assert.equal(result.matched, true);
  assert.ok(result.trace.length > 0);
  const kinds = new Set(result.trace.map((step) => step.kind));
  assert.ok(kinds.has('consume'));
  assert.ok(kinds.has('match'));
  for (const step of result.trace) {
    assert.equal(typeof step.ip, 'number');
    assert.equal(typeof step.sp, 'number');
  }
});

test('counts a visit for every position the engine tests', () => {
  const result = search('ab', 'xxab');
  assert.equal(result.matched, true);
  assert.equal(result.visits.length, 'xxab'.length + 1);
  assert.ok(result.visits[0] >= 1, 'position 0 was inspected');
  assert.ok(result.visits[2] >= 1, 'position 2 was inspected');
});

test('an evil pattern visits one position over and over', () => {
  const text = `${'a'.repeat(24)}!`;
  const result = search('(a+)+$', text, { maxSteps: 60000 });
  assert.equal(result.matched, false);
  assert.equal(result.capped, true, 'should hit the step budget');
  const hottest = Math.max(...result.visits);
  assert.ok(hottest > 1000, `hottest position visited ${hottest} times`);
});

test('stops at the step budget instead of hanging', () => {
  const started = Date.now();
  const result = search('(a+)+$', `${'a'.repeat(40)}!`, { maxSteps: 5000 });
  assert.equal(result.capped, true);
  assert.equal(result.steps, 5000);
  assert.ok(Date.now() - started < 2000);
});

test('truncates the trace but keeps the stats', () => {
  const result = search('(a+)+$', `${'a'.repeat(20)}!`, {
    trace: true,
    traceLimit: 300,
    maxSteps: 60000,
  });
  assert.equal(result.trace.length, 300);
  assert.equal(result.traceTruncated, true);
  assert.ok(result.steps > 300);
});

test('explains a pattern in plain english', () => {
  const { ast } = parse('^(?<year>\\d{4})-[a-z]+$');
  const lines = explain(ast);
  assert.ok(lines.some((line) => line.text.includes('named group "year"')));
  assert.ok(lines.some((line) => line.text.includes('start of the input')));
  assert.ok(lines.every((line) => line.depth >= 0));
});

test('reports capture spans and names', () => {
  const result = search('(?<word>\\w+) (\\w+)', 'hello world');
  assert.equal(result.groupCount, 2);
  assert.deepEqual(result.groupNames, [null, 'word', null]);
  assert.equal(result.groups[0].text, 'hello');
  assert.equal(result.groups[0].name, 'word');
  assert.equal(result.groups[0].start, 0);
  assert.equal(result.groups[0].end, 5);
  assert.equal(result.groups[1].text, 'world');
});

test('rejects unsupported syntax with a useful error', () => {
  assert.throws(() => parse('(?=foo)'), (error) => {
    assert.ok(error instanceof RegexSyntaxError);
    assert.match(error.message, /lookahead/);
    return true;
  });
  assert.throws(() => parse('(?<=foo)'), /lookbehind/);
  assert.throws(() => parse('a*+'), /possessive/);
  assert.throws(() => parse('(abc'), /unterminated group/);
  assert.throws(() => parse('[a-'), /unterminated character class/);
  assert.throws(() => parse('a{3,2}'), /out of order/);
  assert.throws(() => parse('\\9'), /backreference/);
  assert.throws(() => parse('a', 'z'), /unknown flag/);
});
