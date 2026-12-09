'use strict';
// SQL exercises: run the learner's SQL on in-memory SQLite databases the AI built, and compare
// the result with the AI's reference answer run on the same data. Each run is its own process,
// so a runaway query (an endless recursive CTE) is killed at the time limit.
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { compare } = require('./csharp.cjs');

const DEFAULT_LIMIT_MS = 3000;

/** Runs inside the child process: build the database, run `code`, return the rows it ends with. */
function evaluate({ schema, data, code, check }) {
  const { DatabaseSync } = require('node:sqlite');
  const cell = (v) => (v === null ? 'NULL' : ArrayBuffer.isView(v) ? '<blob>' : String(v));
  const lines = (stmt) => { stmt.setReturnArrays(true); return stmt.all().map((r) => r.map(cell).join(' | ')); };
  // Split on ";" outside quotes and comments.
  const split = (sql) => {
    const out = []; let cur = '', q = null;
    for (let i = 0; i < sql.length; i++) {
      const c = sql[i];
      if (q) { cur += c; if ((q === '--' && c === '\n') || (q === '/*' && c === '/' && sql[i - 1] === '*') || c === q) q = null; continue; }
      if (c === '-' && sql[i + 1] === '-') q = '--';
      else if (c === '/' && sql[i + 1] === '*') { q = '/*'; cur += '/*'; i++; continue; }
      else if (c === "'" || c === '"' || c === '`') q = c;
      else if (c === ';') { out.push(cur); cur = ''; continue; }
      cur += c;
    }
    out.push(cur);
    return out.filter((s) => s.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').trim());
  };
  const db = new DatabaseSync(':memory:');
  try { db.exec('PRAGMA foreign_keys = ON;'); db.exec(schema); if (data) db.exec(data); }
  catch (e) { return { setupError: e.message }; }
  let rows = null;
  try {
    // Trigger bodies hold ";" too: run them whole (no result rows).
    if (/\bcreate\s+trigger\b/i.test(code)) db.exec(code);
    else for (const s of split(code)) { const st = db.prepare(s); if (st.columns().length) rows = lines(st); else st.run(); }
  } catch (e) { return { error: e.message }; }
  if (!check) return { rows };
  try { return { rows: lines(db.prepare(check)) }; } catch (e) { return { setupError: `check query: ${e.message}` }; }
}

// A child process, not a worker thread: SQLite runs a query in native code, which only a process kill stops.
const SOURCE = `let input = ''; process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  const started = Date.now(); let r;
  try { r = (${evaluate.toString()})(JSON.parse(input)); } catch (e) { r = { setupError: String(e && e.message || e) }; }
  process.stdout.write(JSON.stringify({ ...r, ms: Date.now() - started }));
});`;

function inChild(job, limitMs, signal) {
  return new Promise((resolve) => {
    // In the app the server runs on Electron's own binary as Node; keep it that way for the child.
    const child = spawn(process.execPath, ['-e', SOURCE], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '', done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', stop); try { child.kill(); } catch {} resolve(r); };
    const stop = () => finish({ aborted: true });
    // The limit covers the process start too (about 50 ms).
    const timer = setTimeout(() => finish({ timeout: true }), limitMs + 300);
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', (e) => finish({ setupError: e.message }));
    child.on('close', () => { try { finish(JSON.parse(out)); } catch { finish({ setupError: 'the SQL runner stopped unexpectedly' }); } });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(job));
  });
}

/** The pose check (validation is synchronous): run the reference on every test; the first problem, or null. */
function referenceProblem({ schema, tests, reference, check, timeLimitMs }) {
  const limit = Math.min(Math.max(Number(timeLimitMs) || DEFAULT_LIMIT_MS, 500), 10000);
  for (const [index, t] of tests.entries()) {
    const run = spawnSync(process.execPath, ['-e', SOURCE], { input: JSON.stringify({ schema, data: t.data ?? '', check: check || '', code: reference }), timeout: limit + 300, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, encoding: 'utf8' });
    let r; try { r = JSON.parse(run.stdout); } catch { r = { setupError: run.error?.code === 'ETIMEDOUT' ? 'reference timed out' : 'the SQL runner stopped unexpectedly' }; }
    const error = r.setupError || r.error || (!r.rows ? 'the reference returns no rows and there is no check query' : null);
    if (error) return `exercise broken, test ${index + 1}: ${error}. Fix the schema, data or reference and pose again.`;
  }
  return null;
}

/** Run `code` and `reference` on every test's data; same result shape as the C# runner. */
async function runSql({ schema, tests, reference, code, check, ordered, timeLimitMs }, signal) {
  const limit = Math.min(Math.max(Number(timeLimitMs) || DEFAULT_LIMIT_MS, 500), 10000);
  const shape = (rows) => (ordered ? rows : [...rows].sort());
  const results = [];
  for (const [index, t] of tests.entries()) {
    const job = { schema, data: t.data ?? '', check: check || '' };
    const ref = await inChild({ ...job, code: reference }, limit, signal);
    const got = await inChild({ ...job, code }, limit, signal);
    if (ref.aborted || got.aborted) return { aborted: true };
    const base = { index, hidden: !!t.hidden, ms: got.ms ?? 0, input: t.data ?? '' };
    if (ref.timeout || ref.setupError || ref.error || !ref.rows) {
      results.push({ ...base, status: 'crash', expected: '', output: '', error: `The exercise itself is broken (not the learner's fault): ${ref.timeout ? 'reference timed out' : ref.setupError || ref.error || 'the reference returns no rows and there is no check query'}` });
      continue;
    }
    const expected = shape(ref.rows).join('\n');
    if (got.timeout) results.push({ ...base, status: 'timeout', expected, output: '' });
    else if (got.setupError || got.error) results.push({ ...base, status: 'crash', expected, output: '', error: got.setupError || got.error });
    else {
      const output = shape(got.rows ?? []).join('\n');
      const diff = got.rows ? compare(expected, output) : { line: 1, expected: expected.split('\n')[0] ?? null, got: '(your SQL returns no rows: end with a SELECT)' };
      results.push({ ...base, status: diff ? 'wrong' : 'pass', expected, output: output.slice(0, 4000), ...(diff ? { diff } : {}) });
    }
  }
  return { compile: { ok: true }, tests: results, passed: results.filter((r) => r.status === 'pass').length, total: results.length };
}

const key = (p) => crypto.createHash('sha256').update(JSON.stringify([p.schema, p.tests.map((t) => [t.data ?? '', !!t.hidden]), p.reference, p.check || '', !!p.ordered])).digest('hex');

const props = {
  schema: { type: 'string', description: 'SQL (SQLite) that creates the tables, run before each test. The statement must describe the tables the learner works with.' },
  tests: {
    type: 'array', minItems: 1, maxItems: 10, description: 'Each test is one database: the schema plus this data. Rows are compared with your reference answer on the same data.',
    items: { type: 'object', additionalProperties: false, required: ['data'], properties: {
      data: { type: 'string', description: 'INSERT statements for this test (may be ""). Vary the data so wrong queries fail (NULLs, ties, empty groups, duplicates).' },
      hidden: { type: 'boolean', description: 'true: the learner does not see this test\'s data or rows, only whether it passed.' },
    } },
  },
  reference: { type: 'string', description: 'Your correct answer, as the learner would write it.' },
  check: { type: 'string', description: 'Optional SELECT run after the learner\'s SQL, whose rows are compared instead (use it when the learner writes INSERT/UPDATE/DELETE/CREATE). Without it, the rows of the learner\'s last SELECT are compared.' },
  ordered: { type: 'boolean', description: 'true when row order matters (the exercise asks for ORDER BY). Otherwise rows are compared in any order.' },
};

function registerSql(ctx) {
  const verified = new Set();
  const text = (t) => ({ content: [{ type: 'text', text: t }], details: {} });

  ctx.registerTools({
    agents: ['practice'],
    create: () => [{
      name: 'sql_check', label: 'Check SQL exercise',
      description: 'Optional: preview an SQL exercise before posing it. Builds an in-memory SQLite database per test (schema + data) and runs your reference answer, returning its rows, so you can see whether the data really tells right from wrong queries. sql_problem checks the reference itself, so you may pose directly.',
      parameters: { type: 'object', additionalProperties: false, required: ['schema', 'tests', 'reference'], properties: props },
      async execute(_id, p, signal) {
        const result = await runSql({ ...p, code: p.reference }, signal);
        if (result.aborted) return text('Stopped.');
        const broken = result.tests.find((t) => t.status !== 'pass');
        if (broken) return text(`Not verified. Test ${broken.index + 1}: ${broken.error || broken.status}`);
        verified.add(key(p));
        return text(`${result.tests.map((t) => `Test ${t.index + 1} rows (${t.expected ? t.expected.split('\n').length : 0}):\n${t.expected || '(none)'}`).join('\n\n')}\n\nVerified: you can pose this exercise with sql_problem using the same schema, tests, reference, check and ordered.`);
      },
    }],
  });

  ctx.registerProblemType({
    id: 'sql', label: 'SQL exercise', contractVersion: 1,
    tool: {
      toolName: 'sql_problem',
      description: [
        'Pose an SQL exercise. The learner writes SQL in a large editor; it runs on SQLite on their computer. Each time they press Run, you receive their SQL, any message they typed, and every test result, hidden ones included (SQL errors, wrong rows with the first difference). Reply briefly: what works, what is wrong and a hint, without writing the answer for them. Conclude as usual once everything passes and the statement\'s rules are met.',
        'You design the exercise from the course: queries, joins, grouping, subqueries, data changes, table creation, whatever fits the material and the learner. Concepts, modelling and theory (entity-relationship, normal forms, relational algebra) stay normal questions and problems.',
        'Posing runs your reference on every test first and refuses a broken exercise (with the error), so there is no need to call sql_check first. Keep the schema and data small: a few tables and a handful of rows per test.',
        'The statement must describe the tables (columns, keys) and what to produce, including column order. SQLite dialect: if the course uses another database, avoid features that differ, or say what to use. modelSolution: the reference in a ```sql block, then a short explanation.',
      ].join('\n'),
    },
    problemSchema: {
      type: 'object', additionalProperties: false, required: ['starter', 'schema', 'tests', 'reference'],
      // shortcut: the reference rides in the payload (the browser could show it to a curious learner); move it server-side if that matters.
      // language: weak models copy it over from coding_problem; accepted and ignored instead of costing a retry.
      properties: { starter: { type: 'string', description: 'What the editor shows at first (often empty or a comment).' }, ...props, language: { type: 'string', description: 'Not needed (always SQL).' } },
    },
    submissionSchema: { type: 'string' },
    validateProblem({ input }) {
      const p = input.payload, problems = [];
      if (!p.tests.some((t) => !t.hidden)) problems.push('at least one test must be visible');
      if (!problems.length && !verified.has(key(p))) { const broken = referenceProblem(p); if (broken) problems.push(broken); else verified.add(key(p)); }
      return problems.length ? problems : undefined;
    },
    async processSubmission({ input, submission, signal }) {
      return runSql({ ...input.payload, code: submission }, signal);
    },
  });

  // The editor's Run button: visible tests only.
  ctx.handle('sql-run', async (input) => {
    const p = input?.payload;
    if (!p || typeof p.schema !== 'string' || !Array.isArray(p.tests) || typeof input.code !== 'string') throw new Error('Bad run request.');
    return runSql({ ...p, tests: p.tests.filter((t) => !t.hidden), code: input.code });
  });
}

module.exports = { registerSql, runSql, referenceProblem };
