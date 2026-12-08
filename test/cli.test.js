import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'cli.js');

function run(args, env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1', ...env },
    });
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    return {
      code: typeof error.status === 'number' ? error.status : 1,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
    };
  }
}

test('--help prints usage on stdout and exits 0', () => {
  const result = run(['--help']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /usage: backtrack <pattern>/);
});

test('no arguments is a usage error', () => {
  const result = run([]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /no pattern given/);
});

test('a match reports positions and exits 0', () => {
  const result = run(['\\d+', 'abc123']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /MATCH at \[3, 6\)/);
});

test('a regex syntax error exits 1 with a caret', () => {
  const result = run(['(', 'x']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /unterminated group/);
  assert.match(result.stderr, /\^/);
});

test('--ci gates on the verdict', () => {
  assert.equal(run(['^\\d{3}$', '123', '--ci']).code, 0);
  assert.equal(run(['(a+)+$', 'a'.repeat(30) + '!', '--ci']).code, 2);
});

test('--json emits a parseable report even when piped', () => {
  const result = run(['(a+)+$', 'aaaa!', '--json']);
  assert.equal(result.code, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.matched, false);
  assert.equal(report.pattern, '(a+)+$');
  assert.ok(Array.isArray(report.visits));
  assert.equal(report.complexity.verdict, 'catastrophic');
});

test('-- ends option parsing so a pattern may start with a dash', () => {
  const result = run(['--', '-a', 'x-a']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /MATCH/);
});

test('a pattern with no backtracking renders cold, not hot', () => {
  const result = run(['a', 'b'.repeat(60)]);
  assert.equal(result.code, 0);
  const lines = result.stdout.split('\n');
  const heat = lines.findIndex((line) => line.includes('backtracking heat'));
  assert.ok(heat >= 0, 'the heat map should be printed');
  const barLine = lines[heat + 2];
  assert.match(barLine, /^[ ▁]+$/, `expected only low ticks, got ${JSON.stringify(barLine)}`);
});

test('the heat strip still shows real hotspots', () => {
  const result = run(['(a+)+$', 'a'.repeat(20) + '!']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /hottest: position/);
  assert.match(result.stdout, /█/);
});
