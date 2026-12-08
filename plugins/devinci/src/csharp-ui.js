// C# exercise editor and results (problem type "csharp", backend in csharp.cjs).
import { Compartment, EditorState } from '@codemirror/state';
import { drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { history, historyKeymap, indentMore, insertNewlineAndIndent, standardKeymap } from '@codemirror/commands';
import { bracketMatching, indentOnInput, indentUnit, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { csharp } from '@codemirror/legacy-modes/mode/clike';
import { standardSQL } from '@codemirror/legacy-modes/mode/sql';
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import { lintGutter, setDiagnostics } from '@codemirror/lint';

const lf = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
// The host keeps these keys (submit, field cycling); the editor gets them through handleKeyDown.
const RESERVED = new Set(['Tab', 'Shift-Tab', 'Enter', 'Shift-Enter', 'Mod-Enter', 'Escape']);

function codeView(parent, code, editable, onChange, mode = csharp) {
  const access = new Compartment();
  const lock = (on) => [EditorState.readOnly.of(!on), EditorView.editable.of(on)];
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: lf(code),
      extensions: [
        lineNumbers(), lintGutter(), history(), drawSelection(), bracketMatching(), indentOnInput(),
        EditorState.tabSize.of(4), indentUnit.of('    '),
        StreamLanguage.define(mode), syntaxHighlighting(oneDarkHighlightStyle),
        access.of(lock(editable)),
        keymap.of([...standardKeymap, ...historyKeymap].filter((b) => ![b.key, b.mac, b.win, b.linux].some((k) => k && RESERVED.has(k)))),
        EditorView.updateListener.of((u) => { if (u.docChanged && onChange) onChange(u.state.doc.toString()); }),
      ],
    }),
  });
  return { view, setEditable: (on) => view.dispatch({ effects: access.reconfigure(lock(on)) }) };
}

/** Underline compile errors that are in the learner's code. */
function markErrors(view, result) {
  const errors = result?.compile && !result.compile.ok ? result.compile.errors.filter((e) => e.line) : [];
  const doc = view.state.doc;
  view.dispatch(setDiagnostics(view.state, errors.filter((e) => e.line <= doc.lines).map((e) => {
    const line = doc.line(e.line), from = Math.min(line.from + Math.max(e.column - 1, 0), line.to);
    return { from, to: Math.max(from, line.to), severity: 'error', message: `${e.message} (${e.code})` };
  })));
}

// kind 'sql': the same workspace for SQL exercises (backend in sql.cjs).
export function csharpRenderer({ call, t: tr, el, kind = 'csharp' }) {
  const SQL = { csCompiling: 'sqlRunning', csInput: 'sqlData', csCrash: 'sqlError', csExpected: 'sqlExpected', csOutput: 'sqlOutput' };
  const t = (k, ...a) => tr(kind === 'sql' && SQL[k] ? SQL[k] : k, ...a);
  const mode = kind === 'sql' ? standardSQL : csharp;
  const pre = (text, cls = '') => el('pre', { class: `dv-cs-pre ${cls}` }, text === '' ? t('csEmpty') : text);

  function renderResults(box, result, onLine) {
    box.replaceChildren();
    if (!result) return;
    if (result.sdk === false) { box.append(el('p', { class: 'dv-cs-bad' }, t('csNoSdk'))); return; }
    if (result.aborted) { box.append(el('p', { class: 'dv-muted' }, t('csStopped'))); return; }
    if (!result.compile.ok) {
      box.append(el('p', { class: 'dv-cs-bad dv-cs-title' }, t('csCompileError')));
      if (!result.compile.errors.length) box.append(pre(result.compile.raw || ''));
      for (const e of result.compile.errors) {
        const where = e.line ? t('csLine', e.line, e.column) : t('csHiddenCode');
        box.append(el('div', { class: 'dv-cs-err' },
          e.line && onLine ? el('button', { type: 'button', class: 'dv-cs-link', onclick: () => onLine(e.line) }, where) : el('strong', {}, where),
          ` ${e.message} `, el('span', { class: 'dv-muted' }, e.code)));
      }
      return;
    }
    const tests = result.tests;
    box.append(el('p', { class: `dv-cs-title ${result.passed === result.total ? 'dv-cs-good' : 'dv-cs-bad'}` }, t('csPassed', result.passed, result.total)));
    const chips = el('div', { class: 'dv-cs-chips' }), detail = el('div', { class: 'dv-cs-detail' });
    const show = (i) => {
      const r = tests[i];
      chips.querySelectorAll('button').forEach((b, j) => b.classList.toggle('dv-cs-on', j === i));
      const label = { pass: t('csPass'), wrong: t('csWrong'), crash: t('csCrash'), timeout: t('csTimeout') }[r.status];
      const parts = [el('p', {}, el('strong', { class: r.status === 'pass' ? 'dv-cs-good' : 'dv-cs-bad' }, label), el('span', { class: 'dv-muted' }, ` · ${r.ms} ms`))];
      if (r.status === 'timeout') parts.push(el('p', { class: 'dv-muted' }, t('csTimeoutHelp')));
      if (r.status === 'crash' && r.error) parts.push(pre(r.error, 'dv-cs-bad'));
      if (r.hidden) parts.push(el('p', { class: 'dv-muted' }, t('csHiddenTest')));
      else {
        if (r.status === 'wrong' && r.diff) parts.push(el('p', {}, t('csDiff', r.diff.line, r.diff.expected, r.diff.got)));
        parts.push(el('div', { class: 'dv-cs-label' }, t('csInput')), pre(r.input),
          el('div', { class: 'dv-cs-label' }, t('csExpected')), pre(r.expected),
          el('div', { class: 'dv-cs-label' }, t('csOutput')), pre(r.output));
      }
      detail.replaceChildren(...parts);
    };
    tests.forEach((r, i) => chips.append(el('button', { type: 'button', class: `dv-cs-chip ${r.status === 'pass' ? 'dv-cs-good' : 'dv-cs-bad'}`, onclick: () => show(i) },
      `${r.status === 'pass' ? '✓' : '✗'} ${t('csTest', i + 1)}${r.hidden ? ' 🔒' : ''}`)));
    box.append(chips, detail);
    const firstFail = tests.findIndex((r) => r.status !== 'pass');
    show(firstFail < 0 ? 0 : firstFail);
  }

  const goTo = (view) => (n) => { const line = view.state.doc.line(Math.min(n, view.state.doc.lines)); view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true }); view.focus(); };

  return {
    id: kind,
    supportedContractVersions: [1],
    layout: 'workspace',
    mountSubmissionEditor(container, context) {
      let active = context.active, disposed = false, syncing = false, running = false, saveTimer = null, pending = null;
      const starter = lf(context.input.payload.starter);
      const first = context.submission.status === 'empty' ? starter : lf(context.submission.value);
      const publish = (code) => { if (!disposed && !syncing && active) context.onChange({ status: code.trim() ? 'ready' : 'unready', value: code }); };
      const flush = () => { clearTimeout(saveTimer); saveTimer = null; if (pending !== null) { void call('csharp-draft-set', { problemId: context.problemId, code: pending }).catch(() => {}); pending = null; } };
      const save = (code) => { pending = code; clearTimeout(saveTimer); saveTimer = setTimeout(flush, 300); };
      const frame = el('div', { class: 'dv-cs dv-cs-ws' });
      const runBtn = el('button', { type: 'button', class: 'dv-cs-run' }, `▶ ${t('csRun')}`);
      const hint = el('span', { class: 'dv-muted' }, t('csRunHelp'));
      const results = el('div', { class: 'dv-cs-results' }, el('p', { class: 'dv-muted' }, t('csResultsHere')));
      const editorBox = el('div', { class: 'dv-cs-editor' });
      frame.append(el('div', { class: 'dv-cs-bar' }, el('span', { class: 'dv-cs-lang' }, kind === 'sql' ? 'SQL' : 'C#'), hint, runBtn), el('div', { class: 'dv-cs-body' }, editorBox, results));
      container.append(frame);
      const editor = codeView(editorBox, first, active, (code) => { publish(code); save(code); }, mode);
      const idle = () => { runBtn.disabled = running || !active; runBtn.textContent = `▶ ${t('csRun')}`; };
      // Run: the visible tests here at once, then the code goes to the AI, which runs every test and reviews it.
      runBtn.addEventListener('click', async () => {
        if (runBtn.disabled) return;
        running = true; runBtn.disabled = true; runBtn.textContent = t('csRunning');
        results.replaceChildren(el('p', { class: 'dv-muted' }, t('csCompiling')));
        try {
          const result = await call(`${kind}-run`, { payload: context.input.payload, code: editor.view.state.doc.toString() });
          if (disposed) return;
          markErrors(editor.view, result);
          renderResults(results, result, goTo(editor.view));
        } catch (e) {
          if (!disposed) results.replaceChildren(el('p', { class: 'dv-cs-bad' }, e.message || String(e)));
        } finally {
          running = false;
          if (!disposed) { idle(); if (active && context.submit) { context.submit(); results.append(el('p', { class: 'dv-muted' }, t('csSent'))); } }
        }
      });
      idle();
      publish(first);
      if (context.submission.status === 'empty') {
        void call('csharp-draft-get', { problemId: context.problemId }).then((code) => {
          const view = editor.view;
          if (disposed || typeof code !== 'string' || code === starter || view.state.doc.toString() !== starter) return;
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code } });
        }).catch(() => {});
      }
      const dispose = () => { if (disposed) return; flush(); disposed = true; editor.view.destroy(); frame.remove(); };
      context.signal.addEventListener('abort', dispose, { once: true });
      return {
        update(next) {
          if (disposed) return;
          if (next.active !== active) { active = next.active; editor.setEditable(active); idle(); if (active) publish(editor.view.state.doc.toString()); }
          if (next.submission.status !== 'empty') {
            const code = lf(next.submission.value), view = editor.view;
            if (code !== view.state.doc.toString()) {
              syncing = true;
              try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code } }); } finally { syncing = false; }
            }
          }
        },
        focus() { if (!disposed && active) editor.view.focus(); },
        handleKeyDown(key) {
          if (disposed || !active) return 'pass';
          if (key === 'Tab') { indentMore(editor.view); return 'handled'; }
          if (key === 'Enter' || key === 'Shift+Enter') { insertNewlineAndIndent(editor.view); return 'handled'; }
          return 'pass';
        },
        dispose,
      };
    },
    mountSubmitted(container, context) {
      const box = el('div', { class: 'dv-cs' }), editorBox = el('div', { class: 'dv-cs-editor' });
      box.append(editorBox);
      container.append(box);
      const editor = codeView(editorBox, context.submission, false, undefined, mode);
      const out = el('div', { class: 'dv-cs dv-cs-results' });
      (context.footerContainer ?? container).append(out);
      if (context.processing && 'error' in context.processing) out.append(el('p', { class: 'dv-cs-bad' }, `${t('csNotRun')} ${context.processing.error}`));
      else if (context.processing) { markErrors(editor.view, context.processing.result); renderResults(out, context.processing.result); }
      return () => { editor.view.destroy(); box.remove(); out.remove(); };
    },
  };
}
