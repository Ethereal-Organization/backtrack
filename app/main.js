import { search, explain, analyze } from '../engine/index.js';

const $ = (id) => document.getElementById(id);

const el = {
  pattern: $('pattern'),
  flags: $('flags'),
  input: $('input'),
  verdict: $('verdict'),
  heat: $('heat'),
  presets: $('presets'),
  reset: $('reset'),
  prev: $('prev'),
  play: $('play'),
  next: $('next'),
  scrub: $('scrub'),
  stepCount: $('stepCount'),
  stepReadout: $('stepReadout'),
  program: $('program'),
  state: $('state'),
  captures: $('captures'),
  explain: $('explain'),
  complexity: $('complexity'),
};

const MAX_TRACE = 20000;
const MAX_STEPS = 400000;
const MAX_HEAT_CELLS = 300;

const state = {
  result: null,
  trace: [],
  index: 0,
  runTimer: null,
  analysisTimer: null,
  playTimer: null,
};

const presets = [
  {
    name: 'evil: nested +',
    pattern: '(a+)+$',
    flags: '',
    text: 'a'.repeat(26) + '!',
  },
  {
    name: 'evil: overlapping |',
    pattern: '(a|aa)+$',
    flags: '',
    text: 'a'.repeat(26) + '!',
  },
  {
    name: 'evil: spaces',
    pattern: '^(\\w+\\s?)*$',
    flags: '',
    text: 'word '.repeat(9) + '!',
  },
  {
    name: 'quadratic',
    pattern: '.*.*=.*',
    flags: '',
    text: 'a'.repeat(34),
  },
  {
    name: 'lazy vs greedy',
    pattern: '<.+?>',
    flags: '',
    text: '<b>bold</b> and <i>italic</i>',
  },
  {
    name: 'email',
    pattern: '^[\\w.+-]+@[\\w-]+\\.[\\w.]+$',
    flags: '',
    text: 'dev@example.com',
  },
  {
    name: 'backreference',
    pattern: '(\\w+) \\1',
    flags: '',
    text: 'the cat the cat sat',
  },
  {
    name: 'word boundary',
    pattern: '\\bcat\\b',
    flags: '',
    text: 'concatenate cat catalog',
  },
];

function fmt(value) {
  return value.toLocaleString('en-US');
}

function duration(ms) {
  return ms < 1 ? `${Math.max(1, Math.round(ms * 1000))} µs` : `${ms.toFixed(1)} ms`;
}

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function metric(value, label) {
  return `<div class="metric"><span class="metric-value">${escapeHtml(value)}</span><span class="metric-label">${escapeHtml(label)}</span></div>`;
}

/* ------------------------------------------------------------------ run */

function schedule() {
  clearTimeout(state.runTimer);
  state.runTimer = setTimeout(run, 140);
  clearTimeout(state.analysisTimer);
  state.analysisTimer = setTimeout(runAnalysis, 320);
}

function stopPlay() {
  if (state.playTimer) {
    clearInterval(state.playTimer);
    state.playTimer = null;
    el.play.textContent = '▶ play';
  }
}

function run() {
  stopPlay();
  const pattern = el.pattern.value;
  const flags = el.flags.value.trim();
  const text = el.input.value;

  let result;
  const started = performance.now();
  try {
    result = search(pattern, text, {
      flags,
      maxSteps: MAX_STEPS,
      trace: true,
      traceLimit: MAX_TRACE,
      saveSnapshots: true,
    });
  } catch (error) {
    renderError(error, pattern);
    return;
  }
  const elapsed = performance.now() - started;

  state.result = result;
  state.trace = result.trace ?? [];
  state.index = 0;

  renderVerdict(result, elapsed);
  renderHeat(result);
  renderStepper();
  renderCaptures(result);
  renderExplain(result);
}

function runAnalysis() {
  const pattern = el.pattern.value;
  const flags = el.flags.value.trim();
  try {
    const report = analyze(pattern, flags, { stepBudget: 60000 });
    renderComplexity(report);
  } catch (error) {
    el.complexity.innerHTML = `<p class="complexity-note">Fix the pattern first — ${escapeHtml(error.message)}</p>`;
  }
}

/* -------------------------------------------------------------- render */

function renderError(error, pattern) {
  state.result = null;
  state.trace = [];
  const isSyntax = error && error.name === 'RegexSyntaxError';
  const index = isSyntax && typeof error.index === 'number' ? error.index : 0;
  const caret = isSyntax ? `${' '.repeat(Math.min(index, pattern.length))}^` : '';
  el.verdict.className = 'verdict is-error';
  el.verdict.innerHTML = `
    <div class="verdict-main"><span class="pill" style="color: var(--bad)">SYNTAX ERROR</span></div>
    <div class="verdict-error">${escapeHtml(error.message)}${caret ? `\n${escapeHtml(pattern)}\n${escapeHtml(caret)}` : ''}</div>`;
  el.heat.innerHTML = '<span class="heat-empty">nothing to profile</span>';
  el.stepReadout.textContent = 'nothing to step through';
  el.program.innerHTML = '';
  el.state.textContent = '';
  el.captures.innerHTML = '<p class="muted">—</p>';
  el.explain.innerHTML = '';
  el.stepCount.textContent = '0 / 0';
  el.scrub.max = '0';
}

function renderVerdict(result, elapsed) {
  el.verdict.className = `verdict ${result.matched ? 'is-match' : 'is-miss'}`;
  const matchInfo = result.matched
    ? `<code class="verdict-text">${escapeHtml(JSON.stringify(result.text))}</code><span class="muted">[${result.start}, ${result.end})</span>`
    : '<span class="muted">no match anywhere in the input</span>';

  el.verdict.innerHTML = `
    <div class="verdict-main">
      <span class="pill">${result.matched ? 'MATCH' : 'NO MATCH'}</span>
      ${matchInfo}
    </div>
    <div class="verdict-metrics">
      ${metric(fmt(result.steps), result.capped ? 'steps (limit hit)' : 'engine steps')}
      ${metric(duration(elapsed), 'engine + trace')}
      ${metric(fmt(result.attempts.length), 'start positions tried')}
      ${metric(fmt(result.length), 'characters of input')}
    </div>`;
}

function renderHeat(result) {
  const visits = result.visits;
  let max = 0;
  for (const value of visits) if (value > max) max = value;

  const cells = [];
  const limit = Math.min(result.input.length, MAX_HEAT_CELLS);
  for (let i = 0; i < limit; i++) {
    const ch = result.input[i];
    const value = visits[i] ?? 0;
    const t = max > 1 ? Math.log1p(value) / Math.log1p(max) : 0;
    const hue = Math.round(200 - t * 192);
    const sat = Math.round(8 + t * 78);
    const light = Math.round(14 + t * 40);
    const display = ch === '\n' ? '⏎' : ch === '\t' ? '⇥' : ch === ' ' ? '&nbsp;' : escapeHtml(ch);
    const title = `position ${i} · ${fmt(value)} visit${value === 1 ? '' : 's'}`;
    cells.push(
      `<span class="heat-cell" style="--h:${hue};--s:${sat}%;--l:${light}%" title="${title}">${display}</span>`,
    );
  }

  const more =
    result.input.length > limit
      ? `<span class="heat-empty">+${fmt(result.input.length - limit)} more characters</span>`
      : '';

  el.heat.innerHTML = cells.length
    ? cells.join('') + more
    : '<span class="heat-empty">type a test string to see the heat</span>';
}

function describeStep(step) {
  switch (step.kind) {
    case 'consume':
      return `consumed ${JSON.stringify(step.ch)} at ${step.sp} → now at ${step.sp + 1}`;
    case 'fail':
      return step.ch === undefined
        ? `needed a character at ${step.sp}, but the input ended — dead end`
        : `could not consume at ${step.sp} (the input has ${JSON.stringify(step.ch)}) — backtracking`;
    case 'assert-ok':
      return `zero-width check passed at ${step.sp}`;
    case 'backref':
      return `backreference matched ${JSON.stringify(step.text)}`;
    case 'save':
      return `saved position ${step.pos} into capture slot ${step.slot}`;
    case 'split':
      return `choice point at ${step.sp}: try instruction ${step.target} first, keep the alternative on the stack`;
    case 'jmp':
      return `jump to instruction ${step.target}`;
    case 'mark':
      return `marked position ${step.sp} as the start of this loop iteration`;
    case 'reset': {
      const groups = [...new Set(step.slots.map((slot) => slot >>> 1))];
      return `cleared capture group${groups.length === 1 ? '' : 's'} ${groups.join(', ')} for this iteration`;
    }
    case 'progress':
      return step.stalled
        ? 'this iteration consumed nothing — rejected as a failed branch, backtracking'
        : 'this iteration consumed input — continuing the loop';
    case 'backtrack':
      return `out of options here — restored the last choice point (instruction ${step.ip}, position ${step.sp})`;
    case 'match':
      return `accepting state reached at ${step.sp}`;
    default:
      return step.kind;
  }
}

function renderStepper() {
  const trace = state.trace;
  if (!trace.length) {
    el.scrub.max = '0';
    el.scrub.value = '0';
    el.stepCount.textContent = '0 / 0';
    el.stepReadout.textContent = 'no steps were recorded';
    el.program.innerHTML = '';
    el.state.textContent = '';
    return;
  }

  const index = Math.max(0, Math.min(state.index, trace.length - 1));
  state.index = index;
  el.scrub.max = String(trace.length - 1);
  el.scrub.value = String(index);
  el.stepCount.textContent = `${fmt(index + 1)} / ${fmt(trace.length)}${state.result?.traceTruncated ? ' (cut)' : ''}`;

  const step = trace[index];
  el.stepReadout.innerHTML = `<span class="op op-${step.kind}">${step.kind}</span>${escapeHtml(describeStep(step))}`;

  const program = state.result.program;
  el.program.innerHTML = program
    .map(
      (instr) =>
        `<li class="${instr.index === step.ip ? 'active' : ''}"><span class="pc">${instr.index}</span><span>${escapeHtml(instr.text)}</span></li>`,
    )
    .join('');
  const active = el.program.querySelector('li.active');
  if (active) active.scrollIntoView({ block: 'nearest' });

  const text = state.result.input;
  const pos = Math.max(0, Math.min(step.sp, text.length));
  const before = text.slice(0, pos);
  const after = text.slice(pos);
  const depth = typeof step.depth === 'number' ? step.depth : '—';
  el.state.innerHTML = `pc ${step.ip}  ·  pos ${pos}/${text.length}  ·  choice stack ${depth}\n\n${escapeHtml(before)}<span class="caret">|</span>${escapeHtml(after)}`;
}

function renderCaptures(result) {
  if (!result.groups.length) {
    el.captures.innerHTML = '<p class="muted">this pattern has no capture groups</p>';
    return;
  }
  el.captures.innerHTML = result.groups
    .map((group) => {
      const name = group.name ? `${group.name} (#${group.index})` : `#${group.index}`;
      const value = group.matched ? JSON.stringify(group.text) : 'unmatched';
      const span = group.matched ? `[${group.start}, ${group.end})` : '—';
      return `<div class="capture-row">
        <span class="capture-name">${escapeHtml(name)}</span>
        <span class="capture-value ${group.matched ? '' : 'empty'}">${escapeHtml(value)}</span>
        <span class="capture-span">${escapeHtml(span)}</span>
      </div>`;
    })
    .join('');
}

function renderExplain(result) {
  const lines = explain(result.ast);
  el.explain.innerHTML = lines
    .map((line) => {
      const shadow = '· '.repeat(line.depth);
      return `<div class="explain-row tone-${line.tone}"><span class="explain-shadow">${escapeHtml(shadow)}</span>${escapeHtml(line.text)}</div>`;
    })
    .join('');
}

function renderComplexity(report) {
  if (!report.points.length) {
    el.complexity.innerHTML = '<p class="complexity-note">not enough measurable steps to judge this pattern</p>';
    return;
  }
  const max = Math.max(...report.points.map((point) => point.steps), 1);
  const rows = report.points
    .map((point) => {
      const width = Math.max(2, Math.round((point.steps / max) * 100));
      const value = point.capped ? `${fmt(point.steps)}+` : fmt(point.steps);
      return `<div class="bar-row">
        <span class="bar-label">${point.length} chars</span>
        <span class="bar-track"><span class="bar" style="width:${width}%"></span></span>
        <span class="bar-value">${value} steps</span>
      </div>`;
    })
    .join('');

  const explosive = report.verdict === 'catastrophic' && report.worst?.capped;
  const growthLabel = explosive
    ? 'exponential — it runs out of step budget'
    : report.exponent
      ? `growth ≈ n^${report.exponent.toFixed(1)}`
      : 'growth not measurable';

  const hints = report.hints.length
    ? `<ul class="hints">${report.hints.map((hint) => `<li>${escapeHtml(hint.text)}</li>`).join('')}</ul>`
    : '';

  el.complexity.innerHTML = `
    <div class="complexity-head">
      <span class="pill pill-${report.verdict}">${report.verdict.toUpperCase()}</span>
      <span>${escapeHtml(growthLabel)}</span>
      <span class="muted">${escapeHtml(report.message)}</span>
    </div>
    <div class="bars">${rows}</div>
    ${hints}
    <p class="complexity-note">Measured by running the pattern on longer inputs built from its own characters (heuristic, not a proof).</p>`;
}

/* --------------------------------------------------------------- wiring */

presets.forEach((preset) => {
  const button = document.createElement('button');
  button.className = 'preset';
  button.textContent = preset.name;
  button.title = `/${preset.pattern}/${preset.flags}`;
  button.addEventListener('click', () => {
    el.pattern.value = preset.pattern;
    el.flags.value = preset.flags;
    el.input.value = preset.text;
    run();
    runAnalysis();
  });
  el.presets.appendChild(button);
});

el.pattern.addEventListener('input', schedule);
el.flags.addEventListener('input', schedule);
el.input.addEventListener('input', schedule);

el.scrub.addEventListener('input', () => {
  stopPlay();
  state.index = Number(el.scrub.value);
  renderStepper();
});

el.reset.addEventListener('click', () => {
  stopPlay();
  state.index = 0;
  renderStepper();
});

el.prev.addEventListener('click', () => {
  stopPlay();
  state.index = Math.max(0, state.index - 1);
  renderStepper();
});

el.next.addEventListener('click', () => {
  stopPlay();
  state.index = Math.min(state.trace.length - 1, state.index + 1);
  renderStepper();
});

el.play.addEventListener('click', () => {
  if (state.playTimer) {
    stopPlay();
    return;
  }
  if (!state.trace.length) return;
  el.play.textContent = '⏸ pause';
  state.playTimer = setInterval(() => {
    if (state.index >= state.trace.length - 1) {
      stopPlay();
      return;
    }
    state.index += 1;
    renderStepper();
  }, 70);
});

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    run();
    runAnalysis();
  }
});

run();
runAnalysis();
