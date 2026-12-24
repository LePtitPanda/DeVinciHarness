'use strict';
// C# exercises: compile the learner's code into an AI-written program and run it on input/output tests.
// Runs local code with the user's permissions (no sandbox); only a time limit and an output cap.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');

const MARK = '// @student';
const OUT_CAP = 64 * 1024;
const DEFAULT_LIMIT_MS = 3000;
const MAX_LIMIT_MS = 10000;
const ENV = { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' };

const INIT_CS = [
  'static class DeVinciHarnessConsole', '{', '    [System.Runtime.CompilerServices.ModuleInitializer]', '    internal static void Init()', '    {',
  '        try { System.Console.OutputEncoding = new System.Text.UTF8Encoding(false); } catch { }',
  '        try { System.Console.InputEncoding = new System.Text.UTF8Encoding(false); } catch { }',
  '    }', '}', '',
].join('\n');
const lf = (s) => String(s).replace(/\r\n?/g, '\n');

/** Line-by-line comparison that ignores line endings and trailing spaces/blank lines. */
function normalize(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}
function compare(expected, actual) {
  const e = normalize(expected), a = normalize(actual);
  for (let i = 0; i < Math.max(e.length, a.length); i++) {
    if (e[i] !== a[i]) return { line: i + 1, expected: e[i] ?? null, got: a[i] ?? null };
  }
  return null;
}

/** Student code goes where the program has the marker line; returns the source and the marker's line (1-based). */
function assemble(program, code) {
  const lines = String(program).replace(/\r\n?/g, '\n').split('\n');
  const at = lines.findIndex((l) => l.trim() === MARK);
  if (at < 0) throw new Error(`program must contain a line "${MARK}"`);
  const student = String(code).replace(/\r\n?/g, '\n').split('\n');
  return { source: [...lines.slice(0, at), ...student, ...lines.slice(at + 1)].join('\n'), start: at + 1, count: student.length };
}
/** Program line → learner line, or null when the line is in the hidden code. */
const toStudentLine = (line, a) => (line >= a.start && line < a.start + a.count ? line - a.start + 1 : null);

function parseErrors(output, a) {
  const seen = new Set(), errors = [];
  for (const m of String(output).matchAll(/Program\.cs\((\d+),(\d+)\): error (CS\d+): (.*?)(?: \[[^\]]*\])?\s*$/gm)) {
    const key = m.slice(1, 5).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const line = toStudentLine(Number(m[1]), a);
    errors.push({ line, column: Number(m[2]), code: m[3], message: m[4].trim(), hidden: line === null });
  }
  return errors;
}

/** Keep the exception message and the stack lines, with program lines turned into learner lines. */
function cleanCrash(stderr, a) {
  return String(stderr).replace(/\r\n?/g, '\n').split('\n')
    .map((l) => l.replace(/ in [^\n]*Program\.cs:line (\d+)/, (_, n) => { const s = toStudentLine(Number(n), a); return s ? ` (your code, line ${s})` : ' (exercise code)'; }))
    .filter((l) => l.trim()).slice(0, 8).join('\n');
}

function exec(cmd, args, { cwd, input, timeoutMs, signal }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let out = '', err = '', timedOut = false, done = false;
    const child = spawn(cmd, args, { cwd, env: ENV, windowsHide: true });
    const kill = () => { try { child.kill(); } catch {} };
    const timer = timeoutMs ? setTimeout(() => { timedOut = true; kill(); }, timeoutMs) : null;
    const onAbort = () => kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => { if (out.length < OUT_CAP) out += d; });
    child.stderr.on('data', (d) => { if (err.length < OUT_CAP) err += d; });
    const finish = (code) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, out: out.slice(0, OUT_CAP), err: err.slice(0, OUT_CAP), timedOut, ms: Date.now() - started });
    };
    child.on('error', (e) => { err += String(e.message || e); finish(-1); });
    child.on('close', finish);
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

function createCsharp(dataDirectory) {
  const root = path.join(dataDirectory, 'csharp');
  let sdk; // Promise<number|null>: highest installed SDK major version
  let known; // the settled value, for synchronous checks
  let queue = Promise.resolve();
  const verified = new Set();

  // shortcut: SDK detection is cached until the app restarts; installing .NET meanwhile needs a restart.
  const sdkMajor = () => (sdk ??= new Promise((resolve) => {
    execFile('dotnet', ['--list-sdks'], { env: ENV, windowsHide: true, timeout: 20000 }, (error, stdout) => {
      const majors = error ? [] : [...String(stdout).matchAll(/^(\d+)\.\d+\.\d+/gm)].map((m) => Number(m[1]));
      known = majors.length ? Math.max(...majors) : null;
      resolve(known);
    });
  }));

  const project = (major) => {
    const dir = path.join(root, 'project');
    fs.mkdirSync(dir, { recursive: true });
    // Invariant culture: 12.5 prints as "12.5", not "12,5" on a French PC.
    const csproj = `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>disable</Nullable><AssemblyName>Exercise</AssemblyName><InvariantGlobalization>true</InvariantGlobalization><UseAppHost>false</UseAppHost><SatelliteResourceLanguages>en</SatelliteResourceLanguages><NoWarn>$(NoWarn);CS0168;CS0219;CS0414;CS8981</NoWarn></PropertyGroup></Project>\n`;
    const file = path.join(dir, 'Exercise.csproj');
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== csproj) fs.writeFileSync(file, csproj);
    // Windows writes redirected console output in the OEM code page (é → �): UTF-8 both ways, before Main.
    const init = path.join(dir, 'Init.cs');
    if (!fs.existsSync(init) || fs.readFileSync(init, 'utf8') !== INIT_CS) fs.writeFileSync(init, INIT_CS);
    return dir;
  };

  /** Compile `code` into `program` and run it on `tests`. Runs are queued: one project folder. */
  function run({ program, code, tests, timeLimitMs }, signal) {
    const job = queue.then(async () => {
      const major = await sdkMajor();
      if (!major) return { sdk: false };
      const a = assemble(program, code);
      const dir = project(major);
      fs.writeFileSync(path.join(dir, 'Program.cs'), a.source);
      const build = await exec('dotnet', ['build', '-c', 'Release', '--nologo', '-v', 'q', '-clp:NoSummary'], { cwd: dir, timeoutMs: 120000, signal });
      if (signal?.aborted) return { aborted: true };
      if (build.code !== 0) {
        const errors = parseErrors(build.out + build.err, a);
        return { compile: { ok: false, errors, ...(errors.length ? {} : { raw: (build.out + build.err).trim().slice(-2000) }) } };
      }
      const dll = path.join(dir, 'bin', 'Release', `net${major}.0`, 'Exercise.dll');
      const limit = Math.min(Math.max(Number(timeLimitMs) || DEFAULT_LIMIT_MS, 500), MAX_LIMIT_MS);
      const results = [];
      for (const [index, t] of tests.entries()) {
        if (signal?.aborted) return { aborted: true };
        const r = await exec('dotnet', [dll], { cwd: dir, input: t.input ?? '', timeoutMs: limit, signal });
        // Results are saved with the chat: keep them small.
        const base = { index, hidden: !!t.hidden, ms: r.ms, input: t.input ?? '', expected: t.expected, output: r.out.slice(0, 4000) };
        if (r.timedOut) results.push({ ...base, status: 'timeout' });
        else if (r.code !== 0) results.push({ ...base, status: 'crash', error: cleanCrash(r.err, a) });
        else {
          const diff = compare(t.expected, r.out);
          results.push({ ...base, status: diff ? 'wrong' : 'pass', ...(diff ? { diff } : {}) });
        }
      }
      return { compile: { ok: true }, tests: results, passed: results.filter((r) => r.status === 'pass').length, total: results.length };
    });
    queue = job.catch(() => {});
    return job;
  }

  // Same exercise = same program, test contents and limit, however the model spelled defaults (hidden: false, 3000 ms).
  const key = (program, tests, timeLimitMs) => crypto.createHash('sha256')
    .update(JSON.stringify([lf(program), tests.map((t) => [lf(t.input ?? ''), normalize(t.expected).join('\n'), !!t.hidden]), Number(timeLimitMs) || DEFAULT_LIMIT_MS]))
    .digest('hex');

  return {
    sdkMajor,
    /** null = no SDK found, undefined = not checked yet. */
    sdkKnown: () => known,
    run,
    markVerified: (p) => verified.add(key(p.program, p.tests, p.timeLimitMs)),
    isVerified: (p) => verified.has(key(p.program, p.tests, p.timeLimitMs)),
  };
}

/** Plain-text report for the AI. */
function describe(result, { showHidden = true } = {}) {
  if (result.sdk === false) return 'No .NET SDK found on this computer (dotnet --list-sdks): C# code cannot run here.';
  if (result.aborted) return 'Stopped.';
  if (!result.compile.ok) {
    if (!result.compile.errors.length) return `Compilation failed:\n${result.compile.raw}`;
    return 'Compilation failed:\n' + result.compile.errors.map((e) => `- ${e.hidden ? 'in the exercise code (not the learner\'s part)' : `line ${e.line}`}, col ${e.column}: ${e.code} ${e.message}`).join('\n');
  }
  const lines = [`${result.passed}/${result.total} tests passed.`];
  for (const t of result.tests) {
    const name = `Test ${t.index + 1}${t.hidden ? ' (hidden)' : ''}`;
    if (t.status === 'pass') { lines.push(`${name}: pass (${t.ms} ms)`); continue; }
    const io = showHidden || !t.hidden ? `\n  input: ${JSON.stringify(t.input)}\n  expected: ${JSON.stringify(t.expected)}\n  output: ${JSON.stringify(t.output.slice(0, 2000))}` : '';
    if (t.status === 'timeout') lines.push(`${name}: time limit exceeded${io}`);
    else if (t.status === 'crash') lines.push(`${name}: crashed\n  ${t.error.replace(/\n/g, '\n  ')}${io}`);
    else lines.push(`${name}: wrong output, first difference at output line ${t.diff.line}: expected ${JSON.stringify(t.diff.expected)}, got ${JSON.stringify(t.diff.got)}${io}`);
  }
  return lines.join('\n');
}

const testsSchema = {
  type: 'array', minItems: 1, maxItems: 20,
  items: {
    type: 'object', additionalProperties: false, required: ['input', 'expected'],
    properties: {
      input: { type: 'string', description: 'Standard input for this run ("" if Main reads nothing).' },
      expected: { type: 'string', description: 'The exact standard output expected (compared line by line; line endings and trailing spaces ignored).' },
      hidden: { type: 'boolean', description: 'true: the learner never sees this test\'s input or expected output, only whether it passed. Hidden tests run only on submit.' },
    },
  },
};
const programDescription = `A complete C# console program (.NET, implicit usings such as System, System.Collections.Generic and System.Linq, invariant culture so 12.5 prints "12.5"). It must contain exactly one line "${MARK}": the learner's code is inserted there, so place it where their code belongs (at the top level if they write whole classes, inside a class if they write members). The program holds everything the learner does not write: earlier classes, helpers, and a Main that reads standard input and prints what the tests compare.`;
const limitSchema = { type: 'integer', minimum: 500, maximum: 10000, description: 'Time limit per test in ms (default 3000). Lower it to require an efficient solution.' };

/** Register the C# check tool, the C# problem type and the editor's Run operation. */
function registerCsharp(ctx) {
  const cs = createCsharp(ctx.dataDirectory);
  void cs.sdkMajor();
  const text = (t) => ({ content: [{ type: 'text', text: t }], details: {} });

  ctx.registerTools({
    agents: ['practice'],
    create: () => [{
      name: 'csharp_check', label: 'Check C# exercise',
      description: `Run C# on the learner's computer to test an exercise before posing it with csharp_problem. Inserts your reference answer at the program's "${MARK}" line, compiles, and runs every test (input on standard input, output compared with expected). Returns compile errors or each test's result. When all tests pass, exactly this program + tests + timeLimitMs may be posed. If a test fails, find out whether the reference, the program or the expected output is wrong and fix that.`,
      parameters: {
        type: 'object', additionalProperties: false, required: ['program', 'reference', 'tests'],
        properties: {
          program: { type: 'string', description: programDescription },
          reference: { type: 'string', description: `Your correct answer: the code the learner should write, exactly as it would replace the "${MARK}" line.` },
          tests: testsSchema,
          timeLimitMs: limitSchema,
        },
      },
      async execute(_id, p, signal) {
        let result;
        try { result = await cs.run({ program: p.program, code: p.reference, tests: p.tests, timeLimitMs: p.timeLimitMs }, signal); }
        catch (e) { return text(`Not run: ${e.message}`); }
        if (result.compile?.ok && result.passed === result.total) {
          cs.markVerified(p);
          return text(`${describe(result)}\nVerified: you can pose this exercise with csharp_problem using the same program, tests and timeLimitMs.`);
        }
        return text(describe(result));
      },
    }],
  });

  ctx.registerProblemType({
    id: 'csharp', label: 'C# exercise', contractVersion: 1,
    tool: {
      toolName: 'csharp_problem',
      description: [
        'Pose a C# coding exercise. The learner writes code in a large editor. Each time they press Run, you receive their code, any message they typed, and every test result, hidden ones included (compile errors with their own line numbers, wrong output with the first differing line, crashes with the line, time limits). They also see the visible results themselves. Reply briefly: what works, what is wrong and a hint toward fixing it, without writing the answer for them. Conclude as usual once everything passes and the rules in the statement are met.',
        'You design the exercise from the course: what the learner writes, how much is given, and how it is tested. Use what fits the material and the learner rather than one fixed format.',
        `Before posing, call csharp_check with the same program, tests and timeLimitMs plus your reference answer; this pose is refused until exactly that passed.`,
        'The statement must say what to write (names, signatures, output format) and any rule the tests cannot check (for example: recursion only, no LINQ). You check those rules yourself when reviewing. modelSolution: the reference answer in a ```csharp block, then a short explanation.',
      ].join('\n'),
    },
    problemSchema: {
      type: 'object', additionalProperties: false, required: ['starter', 'program', 'tests'],
      properties: {
        starter: { type: 'string', description: 'What the editor shows at first (for example signatures to complete, a partial class, code to fix, or nothing).' },
        program: { type: 'string', description: programDescription },
        tests: { ...testsSchema, description: 'At least one visible test, so the learner can run it.' },
        timeLimitMs: limitSchema,
      },
    },
    submissionSchema: { type: 'string' },
    validateProblem({ input }) {
      const p = input.payload, problems = [];
      if (cs.sdkKnown() === null) return ['No .NET SDK on this computer, so C# cannot run here. Pose a normal problem instead (the learner writes the code as text).'];
      if (String(p.program).split(/\r?\n/).filter((l) => l.trim() === MARK).length !== 1) problems.push(`program must contain the line "${MARK}" exactly once`);
      if (!p.tests.some((t) => !t.hidden)) problems.push('at least one test must be visible');
      if (!problems.length && !cs.isVerified(p)) problems.push('not verified: call csharp_check with this exact program, tests and timeLimitMs (and your reference answer) until every test passes, then pose again');
      return problems.length ? problems : undefined;
    },
    async processSubmission({ input, submission, signal }) {
      return cs.run({ program: input.payload.program, code: submission, tests: input.payload.tests, timeLimitMs: input.payload.timeLimitMs }, signal);
    },
  });

  // The editor's Run button: visible tests only, nothing is submitted.
  ctx.handle('csharp-run', async (input) => {
    const payload = input?.payload;
    if (!payload || typeof payload.program !== 'string' || !Array.isArray(payload.tests) || typeof input.code !== 'string') throw new Error('Bad run request.');
    return cs.run({ program: payload.program, code: input.code, tests: payload.tests.filter((t) => !t.hidden), timeLimitMs: payload.timeLimitMs });
  });
}

/** Editor drafts by problem id, for C# and SQL, so code survives closing the app. Newest 50 kept. */
function registerDrafts(ctx) {
  const draftsFile = path.join(ctx.dataDirectory, 'csharp-drafts.json');
  const readDrafts = () => { try { return JSON.parse(fs.readFileSync(draftsFile, 'utf8')); } catch { return {}; } };
  ctx.handle('csharp-draft-get', async (input) => readDrafts()[String(input?.problemId)]?.code ?? null);
  ctx.handle('csharp-draft-set', async (input) => {
    if (typeof input?.problemId !== 'string' || typeof input.code !== 'string' || input.code.length > 200000) throw new Error('Bad draft.');
    const drafts = readDrafts();
    drafts[input.problemId] = { code: input.code, at: Date.now() };
    const kept = Object.fromEntries(Object.entries(drafts).sort((a, b) => b[1].at - a[1].at).slice(0, 50));
    fs.mkdirSync(ctx.dataDirectory, { recursive: true });
    fs.writeFileSync(draftsFile, JSON.stringify(kept));
    return true;
  });
}

module.exports = { createCsharp, registerCsharp, registerDrafts, describe, compare, assemble, parseErrors, MARK };
