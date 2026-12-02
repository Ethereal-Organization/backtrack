import test from 'node:test';
import assert from 'node:assert/strict';
import { search } from '../engine/index.js';

/**
 * Differential stress test for the two places this engine is easiest to get
 * subtly wrong: captures under repetition, and loops whose body can match the
 * empty string. Native RegExp is the oracle.
 */

const atoms = [
  'a',
  'b',
  '.',
  '[ab]',
  '[^a]',
  '\\w',
  '\\d',
  '(a)',
  '(a?)',
  '(a*)',
  '(a|)',
  '()',
  '(?:a|b)',
  '(a|b)',
  '(a)(b)',
  '((a))',
];

const quantifiers = ['', '?', '*', '+', '{0,2}', '{1,2}', '{0,}', '*?', '+?', '??'];

const inputs = ['', 'a', 'b', 'aa', 'ab', 'ba', 'aaa', 'aab', 'abab', '123', 'x', 'uu'];

const simple = [];
for (const atom of atoms) {
  for (const quantifier of quantifiers) {
    simple.push(`${atom}${quantifier}`);
  }
}

const composed = [
  '(a?)*b',
  '(a*)*b',
  '(a?)+b',
  '(a?)(a?)b',
  '(a|aa)*b',
  '(a*)+b',
  '(a?)*?b',
  '(a?)*?$',
  '^(a?)*$',
  '^(a*)*$',
  '^(a?)+$',
  '(a|)*b',
  '(a|)*?b',
  '((a?)*)*b',
  '(a?)(b?)*c',
  '((a)|b)*c',
  '(a(b?))*c',
  '(a?*)*b',
  '(a*)?b',
  '(a?)?b',
  '(a{0,2})*b',
  '(a{1,2})*b',
  '(a+?)*b',
  '(a+?)+b',
  '(\\w?)*$',
  '(\\w*)*$',
  '^()*$',
  '^()+$',
  '()()a',
  '(())*a',
  '(a|b|)*c',
  '(a|b|)*?c',
  '(a*)b\\1',
  '(a+)(a*)',
  '(a*)(a*)',
  '(a?)(a?)',
  '(a|ab)+c',
  '(ab|a)+c',
  '((a*)*)b',
  '((a?)+)+b',
  '^(a?){2,4}$',
  '(a?){0,2}',
  '(a|b)?(a|b)?',
  '(a)(a)*',
  '(a)*(a)',
  '((a)(b)?)*',
  '(a??)*(b?)',
  '(?:()|a)*b',
  '(|a)*b',
  '(|a)+b',
  '((|a))*b',
  '^\\s*(\\w+)',
  '(a)?\\1',
  '(a*)\\1',
  '(a+)-\\1',
  '(a)?\\1b',
  '(a|b)\\1',
  '(a)(b)?\\2',
  '(^)*a',
  '(\\b)*a',
  '($)*a',
  '((a?)*)*',
  '((a*)*b)*',
  '((a)|(b))*',
  '(a?)(b?)(c?)',
  '((a?)(b?))*c',
  '\\u{2}',
  '(a{2,3}){1,2}',
  '^(a|)*$',
];

/** Two-piece patterns catch capture-clearing bugs that single atoms cannot:
 * group state has to be right across sequences, not just inside one repeat. */
const pairAtoms = ['a', '(a?)', '(a*)', '(a)', '(a|b)', '(a|)'];
const pairQuants = ['', '?', '*', '{0,2}'];
const pairInputs = ['', 'a', 'ab', 'aab', 'ba'];

test('two-piece patterns agree with native RegExp', () => {
  const failures = [];
  for (const atom of pairAtoms) {
    for (const quant of pairQuants) {
      for (const atom2 of pairAtoms) {
        for (const quant2 of pairQuants) {
          const pattern = `${atom}${quant}${atom2}${quant2}`;
          let native;
          try {
            native = new RegExp(pattern);
          } catch {
            continue;
          }
          for (const text of pairInputs) {
            const expected = native.exec(text);
            const actual = search(pattern, text, { maxSteps: 100000 });
            const label = `/${pattern}/ on ${JSON.stringify(text)}`;
            if (expected === null) {
              if (actual.matched) failures.push(`${label}: engine matched, native did not`);
              continue;
            }
            if (!actual.matched) {
              failures.push(`${label}: native matched ${JSON.stringify(expected[0])}, engine did not`);
              continue;
            }
            if (actual.text !== expected[0]) {
              failures.push(`${label}: text ${JSON.stringify(actual.text)} != ${JSON.stringify(expected[0])}`);
            }
            for (let group = 1; group < expected.length; group++) {
              const got = actual.groups[group - 1]?.text ?? null;
              const want = expected[group] ?? null;
              if (got !== want) {
                failures.push(`${label}: group ${group} ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
              }
            }
          }
        }
      }
    }
  }
  assert.deepEqual(failures.slice(0, 20), [], `${failures.length} divergence(s)`);
});

test('captures under repetition and empty loops agree with native RegExp', () => {
  const patterns = [...simple, ...composed];
  const failures = [];

  for (const pattern of patterns) {
    let native;
    try {
      native = new RegExp(pattern);
    } catch {
      continue;
    }

    for (const text of inputs) {
      const expected = native.exec(text);
      let actual;
      try {
        actual = search(pattern, text, { maxSteps: 200000 });
      } catch (error) {
        failures.push(`/${pattern}/ on ${JSON.stringify(text)} threw ${error.message}`);
        continue;
      }

      const label = `/${pattern}/ on ${JSON.stringify(text)}`;

      if (expected === null) {
        if (actual.matched) {
          failures.push(`${label}: engine matched ${JSON.stringify(actual.text)} at ${actual.start}, native did not`);
        }
        continue;
      }

      if (!actual.matched) {
        failures.push(`${label}: native matched ${JSON.stringify(expected[0])} at ${expected.index}, engine did not`);
        continue;
      }

      if (actual.start !== expected.index) {
        failures.push(`${label}: index ${actual.start} != ${expected.index}`);
      }
      if (actual.text !== expected[0]) {
        failures.push(`${label}: text ${JSON.stringify(actual.text)} != ${JSON.stringify(expected[0])}`);
      }
      for (let group = 1; group < expected.length; group++) {
        const got = actual.groups[group - 1]?.text ?? null;
        const want = expected[group] ?? null;
        if (got !== want) {
          failures.push(
            `${label}: group ${group} ${JSON.stringify(got)} != ${JSON.stringify(want)}`,
          );
        }
      }
    }
  }

  assert.deepEqual(failures.slice(0, 25), [], `${failures.length} divergence(s)`);
});
