// A small, safe formula language for the materials calculator (no eval, no access to anything but the given numbers).
//
//   numbers 12, 0.5, 1e3       variables  length, height, guests …
//   + - * / % ^ (power)       comparisons < <= > >= == !=   logic && || !   ( )
//   functions: ceil(x) floor(x) round(x[, decimals]) min(a, b, …) max(a, b, …) abs(x) sqrt(x) if(test, yes, no) pi
//
// compile(src) → { names: [variables used], run(vars) → number }. Errors are plain sentences for the person editing.
const FUNCS = {
  ceil: [1, 1, x => Math.ceil(x - 1e-9)],
  floor: [1, 1, x => Math.floor(x + 1e-9)],
  round: [1, 2, (x, d = 0) => { const f = 10 ** Math.max(0, Math.min(6, Math.round(d))); return Math.round((x + Number.EPSILON) * f) / f; }],
  min: [1, 20, (...a) => Math.min(...a)],
  max: [1, 20, (...a) => Math.max(...a)],
  abs: [1, 1, Math.abs],
  sqrt: [1, 1, x => (x < 0 ? NaN : Math.sqrt(x))],
  if: [3, 3, null] // lazy
};

function tokenize(src) {
  const s = String(src || ''), out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (num) { out.push({ t: 'n', v: Number(num[0]), at: i }); i += num[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
    if (id) { out.push({ t: 'id', v: id[0], at: i }); i += id[0].length; continue; }
    const op = /^(<=|>=|==|!=|&&|\|\||[-+*/%^()<>!,×÷])/.exec(s.slice(i));
    if (op) { out.push({ t: 'op', v: op[0] === '×' ? '*' : op[0] === '÷' ? '/' : op[0], at: i }); i += op[0].length; continue; }
    throw new Error(`"${c}" is not allowed in a formula (position ${i + 1})`);
  }
  out.push({ t: 'end', at: s.length });
  return out;
}

const BIN = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '^': 8 };

function parse(src) {
  const tk = tokenize(src);
  let p = 0;
  const peek = () => tk[p], next = () => tk[p++];
  const expect = v => { const x = next(); if (x.t !== 'op' || x.v !== v) throw new Error(`"${v}" expected at position ${x.at + 1}`); };
  function primary() {
    const x = next();
    if (x.t === 'n') return { k: 'n', v: x.v };
    if (x.t === 'id') {
      if (peek().t === 'op' && peek().v === '(') {
        const f = FUNCS[x.v.toLowerCase()];
        if (!f) throw new Error(`Unknown function "${x.v}" – use ceil, floor, round, min, max, abs, sqrt or if`);
        next(); const args = [];
        if (!(peek().t === 'op' && peek().v === ')')) { args.push(expr(0)); while (peek().t === 'op' && peek().v === ',') { next(); args.push(expr(0)); } }
        expect(')');
        if (args.length < f[0] || args.length > f[1]) throw new Error(`${x.v}() takes ${f[0] === f[1] ? f[0] : f[0] + '–' + f[1]} value${f[1] > 1 ? 's' : ''}`);
        return { k: 'f', f: x.v.toLowerCase(), args };
      }
      if (x.v.toLowerCase() === 'pi') return { k: 'n', v: Math.PI };
      return { k: 'v', v: x.v };
    }
    if (x.t === 'op' && x.v === '(') { const e = expr(0); expect(')'); return e; }
    if (x.t === 'op' && (x.v === '-' || x.v === '+' || x.v === '!')) return { k: 'u', op: x.v, a: unary() };
    if (x.t === 'end') throw new Error('The formula is incomplete');
    throw new Error(`Unexpected "${x.v}" at position ${x.at + 1}`);
  }
  function unary() { return primary(); }
  function expr(minPrec) {
    let left = primary();
    for (;;) {
      const o = peek();
      if (o.t !== 'op' || !BIN[o.v] || BIN[o.v] < minPrec) break;
      next();
      const prec = BIN[o.v];
      const right = expr(o.v === '^' ? prec : prec + 1); // ^ is right-associative
      left = { k: 'b', op: o.v, a: left, b: right };
    }
    return left;
  }
  if (!String(src || '').trim()) throw new Error('Enter a formula');
  const ast = expr(0);
  if (peek().t !== 'end') throw new Error(`Unexpected "${peek().v}" at position ${peek().at + 1}`);
  return ast;
}

function names(ast, out = new Set()) {
  if (ast.k === 'v') out.add(ast.v);
  else if (ast.k === 'u') names(ast.a, out);
  else if (ast.k === 'b') { names(ast.a, out); names(ast.b, out); }
  else if (ast.k === 'f') ast.args.forEach(a => names(a, out));
  return out;
}

function run(ast, vars) {
  switch (ast.k) {
    case 'n': return ast.v;
    case 'v': {
      if (!Object.prototype.hasOwnProperty.call(vars, ast.v)) throw new Error(`"${ast.v}" is not one of the requirements`);
      return Number(vars[ast.v]) || 0;
    }
    case 'u': { const a = run(ast.a, vars); return ast.op === '-' ? -a : ast.op === '!' ? (a ? 0 : 1) : a; }
    case 'f': {
      if (ast.f === 'if') return run(ast.args[0], vars) ? run(ast.args[1], vars) : run(ast.args[2], vars);
      return FUNCS[ast.f][2](...ast.args.map(a => run(a, vars)));
    }
    case 'b': {
      if (ast.op === '&&') return run(ast.a, vars) && run(ast.b, vars) ? 1 : 0;
      if (ast.op === '||') return run(ast.a, vars) || run(ast.b, vars) ? 1 : 0;
      const a = run(ast.a, vars), b = run(ast.b, vars);
      switch (ast.op) {
        case '+': return a + b; case '-': return a - b; case '*': return a * b;
        case '/': return b === 0 ? 0 : a / b; // nothing divided by nothing: no material, not an error
        case '%': return b === 0 ? 0 : a % b; case '^': return a ** b;
        case '<': return a < b ? 1 : 0; case '<=': return a <= b ? 1 : 0; case '>': return a > b ? 1 : 0; case '>=': return a >= b ? 1 : 0;
        case '==': return Math.abs(a - b) < 1e-9 ? 1 : 0; case '!=': return Math.abs(a - b) >= 1e-9 ? 1 : 0;
      }
    }
  }
  throw new Error('Bad formula');
}

const cache = new Map();
function compile(src) {
  const key = String(src);
  if (cache.has(key)) return cache.get(key);
  const ast = parse(key);
  const c = { names: [...names(ast)], run: vars => { const v = run(ast, vars); if (!Number.isFinite(v)) throw new Error('The formula gives no number (check for a square root of a negative number)'); return v; } };
  if (cache.size > 2000) cache.clear();
  cache.set(key, c);
  return c;
}
const evaluate = (src, vars) => compile(src).run(vars);

module.exports = { compile, evaluate, parse };
