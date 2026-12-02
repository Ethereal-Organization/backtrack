import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { analyze } from '../engine/index.js';

test('nested unbounded quantifier is catastrophic', () => {
  const report = analyze('(a+)+$');
  assert.equal(report.verdict, 'catastrophic');
  assert.ok(report.hints.some((hint) => hint.kind === 'nested-repeat'));
});

test('overlapping alternation inside a repeat is catastrophic', () => {
  const report = analyze('^(a|aa)+$');
  assert.equal(report.verdict, 'catastrophic');
});

test('repeated optional group is catastrophic', () => {
  const report = analyze('^(\\w+\\s?)*$');
  assert.equal(report.verdict, 'catastrophic');
});

test('literal patterns are linear', () => {
  const report = analyze('^hello$');
  assert.equal(report.verdict, 'linear');
  assert.equal(report.hints.length, 0);
});

test('a simple class loop is linear', () => {
  const report = analyze('^[a-z]+$');
  assert.equal(report.verdict, 'linear');
});

test('bounded repetition is linear', () => {
  const report = analyze('^\\d{3}-\\d{4}$');
  assert.ok(['linear', 'watch'].includes(report.verdict), report.verdict);
});

test('the report includes the measured growth curve', () => {
  const report = analyze('(a+)+$');
  assert.ok(report.points.length >= 2);
  for (const point of report.points) {
    assert.equal(typeof point.length, 'number');
    assert.equal(typeof point.steps, 'number');
  }
  assert.ok(report.exponent >= 0);
});

test('cli exits 2 on a catastrophic pattern when asked to gate', () => {
  const text = `${'a'.repeat(34)}!`;
  const run = spawnSync(process.execPath, ['cli.js', '(a+)+$', text, '--ci'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stdout, /NO MATCH/);
});

test('cli exits 0 on a safe pattern', () => {
  const run = spawnSync(process.execPath, ['cli.js', '^hello$', 'hello', '--ci'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /MATCH/);
});

test('cli emits json when asked', () => {
  const run = spawnSync(process.execPath, ['cli.js', 'a+', 'baaa', '--json', '--no-analysis'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.matched, true);
  assert.equal(report.match.start, 1);
  assert.equal(report.match.text, 'aaa');
});
