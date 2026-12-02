#!/usr/bin/env node
/**
 * Build a single self-contained HTML file from the modular app.
 *
 * `index.html` loads ES modules, which browsers refuse to do over file://. The
 * dist file has no imports at all: engine and UI are inlined in one <script>,
 * so `dist/backtrack.html` opens by double-clicking it, offline, forever.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const ENTRY = 'app/main.js';

const modules = new Map();

const toId = (absolutePath) => relative(ROOT, absolutePath).split(sep).join('/');

function resolveSpecifier(fromId, specifier) {
  if (!specifier.startsWith('.')) {
    throw new Error(`bare import "${specifier}" in ${fromId}: the builder only inlines relative imports`);
  }
  return toId(resolve(ROOT, dirname(fromId), specifier));
}

function transform(id, raw) {
  const deps = new Set();
  const exported = new Map();
  let code = raw;

  // export { a, b as c } from './x.js'
  code = code.replace(
    /^export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?[ \t]*$/gm,
    (_, names, specifier) => {
      const dep = resolveSpecifier(id, specifier);
      deps.add(dep);
      const pairs = names
        .split(',')
        .map((piece) => piece.trim())
        .filter(Boolean)
        .map((piece) => {
          const [local, alias] = piece.split(/\s+as\s+/);
          return { local: local.trim(), exported: (alias ?? local).trim() };
        });
      const bindings = pairs
        .map((pair) => (pair.local === pair.exported ? pair.local : `${pair.local}: ${pair.exported}`))
        .join(', ');
      const lines = [`const { ${bindings} } = __require(${JSON.stringify(dep)});`];
      for (const pair of pairs) {
        lines.push(`__exports[${JSON.stringify(pair.exported)}] = ${pair.exported};`);
      }
      return lines.join('\n');
    },
  );

  // import { a, b as c } from './x.js'
  code = code.replace(
    /^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?[ \t]*$/gm,
    (_, names, specifier) => {
      const dep = resolveSpecifier(id, specifier);
      deps.add(dep);
      const bindings = names
        .split(',')
        .map((piece) => piece.trim())
        .filter(Boolean)
        .map((piece) => {
          const [local, alias] = piece.split(/\s+as\s+/);
          return alias ? `${local.trim()}: ${alias.trim()}` : local.trim();
        })
        .join(', ');
      return `const { ${bindings} } = __require(${JSON.stringify(dep)});`;
    },
  );

  code = code.replace(/^export\s+(async\s+)?function\s+([A-Za-z0-9_$]+)/gm, (_, asyncKw, name) => {
    exported.set(name, name);
    return `${asyncKw ?? ''}function ${name}`;
  });

  code = code.replace(/^export\s+class\s+([A-Za-z0-9_$]+)/gm, (_, name) => {
    exported.set(name, name);
    return `class ${name}`;
  });

  code = code.replace(/^export\s+(const|let|var)\s+([A-Za-z0-9_$]+)/gm, (_, kind, name) => {
    exported.set(name, name);
    return `${kind} ${name}`;
  });

  code = code.replace(/^export\s*\{([^}]*)\};?[ \t]*$/gm, (_, names) => {
    for (const piece of names.split(',').map((part) => part.trim()).filter(Boolean)) {
      const [local, alias] = piece.split(/\s+as\s+/);
      exported.set((alias ?? local).trim(), local.trim());
    }
    return '';
  });

  if (/^[ \t]*(import|export)[ \t]/m.test(code)) {
    throw new Error(`${id}: unsupported import/export form survived the transform`);
  }

  const assignments = [...exported]
    .map(([name, local]) => `  __exports[${JSON.stringify(name)}] = ${local};`)
    .join('\n');

  return { deps: [...deps], code: `${code}\n${assignments}\n` };
}

function addModule(id) {
  if (modules.has(id)) return;
  modules.set(id, { code: '', deps: [] });
  const raw = readFileSync(join(ROOT, id), 'utf8');
  const { deps, code } = transform(id, raw);
  modules.set(id, { deps, code });
  for (const dep of deps) addModule(dep);
}

addModule(ENTRY);

const bundle = `(() => {
  const __defs = Object.create(null);
  const __cache = Object.create(null);
  const __def = (id, factory) => { __defs[id] = factory; };
  const __require = (id) => {
    if (__cache[id]) return __cache[id];
    const exported = (__cache[id] = {});
    const factory = __defs[id];
    if (!factory) throw new Error('missing module: ' + id);
    factory(exported);
    return exported;
  };
${[...modules]
  .map(([id, mod]) => `  __def(${JSON.stringify(id)}, function (__exports) {\n${mod.code}\n  });`)
  .join('\n')}
  __require(${JSON.stringify(ENTRY)});
})();`.replaceAll('</script', '<\\/script');

const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const css = readFileSync(join(ROOT, 'app/style.css'), 'utf8');

// Replacements must be functions: the bundle contains `$'` and `$&` sequences
// (regex sources!), which are special in string replacement patterns.
const built = html
  .replace('<link rel="stylesheet" href="app/style.css" />', () => `<style>\n${css}</style>`)
  .replace(
    '<script type="module" src="app/main.js"></script>',
    () => `<script>\n${bundle}\n</script>`,
  );

if (built === html) {
  throw new Error('builder did not replace the stylesheet or the module script — index.html changed?');
}

mkdirSync(join(ROOT, 'dist'), { recursive: true });
const out = join(ROOT, 'dist/backtrack.html');
writeFileSync(out, built, 'utf8');

const kb = (built.length / 1024).toFixed(1);
console.log(`built dist/backtrack.html — ${kb} KB, ${modules.size} modules, 0 imports`);
