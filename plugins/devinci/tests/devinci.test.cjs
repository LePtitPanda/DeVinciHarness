'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { parseIcs, between, formatEvent } = require('../src/ics.cjs');
const { createMoodle, flatten, stripHtml } = require('../src/moodle.cjs');
const { parseLaunchUrl } = require(path.join(__dirname, '../../../electron/devinci.cjs'));

const ICS = [
  'BEGIN:VCALENDAR', 'BEGIN:VTIMEZONE', 'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'END:DAYLIGHT', 'END:VTIMEZONE',
  'BEGIN:VEVENT', 'SUMMARY:[MESIMA110225]Algèbre [Examen]', 'DTSTART:20261128T094500', 'DTEND:20261128T104500',
  'LOCATION:PARC-A403 (44),PARC-A404 (44),PARC-A405 (44),PARC-A406 (44)', 'TITLE:Algèbre', 'TYPECOURS:Examen', 'END:VEVENT',
  'BEGIN:VEVENT', 'SUMMARY:[X]Mécanique [CM]DUPONT', 'DTSTART:20261120T081500', 'DTEND:20261120T094500', 'LOCATION:PÔLE-AMPHI-C (2', ' 50)', 'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

test('ics: only VEVENTs, sorted, exams flagged, folded lines joined', () => {
  const events = parseIcs(ICS);
  assert.equal(events.length, 2);
  assert.equal(events[0].start, '2026-11-20T08:15');
  assert.equal(events[0].title, 'Mécanique');
  assert.equal(events[0].type, 'CM');
  assert.equal(events[0].location, 'PÔLE-AMPHI-C (250)');
  assert.equal(events[1].exam, true);
  assert.equal(between(events, '2026-11-21T00:00', '2026-12-01T00:00').length, 1);
  assert.match(formatEvent(events[1]), /4 rooms \(whole year group\)/);
});

test('moodle: write functions are blocked before any request', async () => {
  let requests = 0;
  const m = createMoodle({ getToken: async () => 'a'.repeat(32), fetchImpl: async () => { requests++; return new Response('{}'); } });
  await assert.rejects(m.call('mod_assign_save_submission', {}), /Blocked/);
  await assert.rejects(m.call('core_message_send_instant_messages', {}), /Blocked/);
  assert.equal(requests, 0);
});

test('moodle: downloads only from the school web-service file path', async () => {
  const seen = [];
  const m = createMoodle({ getToken: async () => 'tok', fetchImpl: async (url) => { seen.push(String(url)); return new Response('x'); } });
  await assert.rejects(m.download('https://evil.example/webservice/pluginfile.php/1/a.pdf'), /Only De Vinci/);
  await assert.rejects(m.download('https://learning.devinci.fr/webservice/pluginfile.php/../../login/logout.php'), /Only De Vinci/);
  await m.download('https://learning.devinci.fr/webservice/pluginfile.php/12/mod_resource/content/1/cours.pdf');
  assert.deepEqual(seen, ['https://learning.devinci.fr/webservice/pluginfile.php/12/mod_resource/content/1/cours.pdf?token=tok']);
});

test('moodle: PHP-style params and HTML stripping', () => {
  assert.equal(flatten({ courseids: [3, 4], a: 1 }).toString(), 'courseids%5B0%5D=3&courseids%5B1%5D=4&a=1');
  assert.equal(stripHtml('<p>Exam: ch. 3&amp;4</p><p>Bring&nbsp;a pen</p>'), 'Exam: ch. 3&4\nBring a pen');
});

test('sign-in: accepts only a launch result signed for this passport', () => {
  const token = 'f'.repeat(32), passport = '12345';
  const sig = crypto.createHash('md5').update('https://learning.devinci.fr' + passport).digest('hex');
  const url = (s) => `moodlemobile://token=${Buffer.from(`${s}:::${token}:::private`).toString('base64')}`;
  assert.equal(parseLaunchUrl(url(sig), passport), token);
  assert.throws(() => parseLaunchUrl(url(sig), '99999'), /could not be verified/);
});

test('groups: hide deadlines that clearly name another TD group or campus', () => {
  const { otherGroup } = require('../src/groups.cjs');
  const hide = (n) => otherGroup(n, 'D', 'Paris');
  assert.equal(hide('TD11-12 GR-D doit être rendu'), false);
  for (const n of ['TD11-12_FTG', 'TD_9-19_FTI', 'TD7_8_ Gp J', 'Dépôt TD7-8 Gp G', 'TD 11-12 Gr-F', 'TD 1-2 Nantes B']) assert.equal(hide(n), true, n);
  for (const n of ['Dépôt livrable 3', 'Programme final', 'Rendu graphe A*']) assert.equal(hide(n), false, n);
  assert.equal(otherGroup('TD7_8_ Gp J', '', 'Paris'), false, 'no group set: show everything from this campus');
});

test('moodle: entity-encoded names are decoded', () => {
  const { decodeEntities } = require('../src/moodle.cjs');
  assert.equal(decodeEntities('Algorithmique &amp; POO'), 'Algorithmique & POO');
});

test('finder: cheap model picks courses then files; invented picks are dropped', async () => {
  const { findMaterial, formatPicks } = require('../src/finder.cjs');
  const leoTree = {
    root: { children: { directories: [{ _id: 'e1', name: 'ESILV' }], files: [] } },
    e1: { children: { directories: [{ _id: 'y2', name: 'Année 2' }], files: [] } },
    y2: { children: { directories: [{ _id: 'alg', name: 'Algèbre linéaire' }, { _id: 'meca', name: 'Mécanique' }], files: [] } },
    alg: { children: { directories: [], files: [{ _id: 'x1', name: 'DE 2025.pdf' }] } },
  };
  const prompts = [];
  const answers = ['{"courseIds":[7, 999],"leoFolderIds":["alg","nope"]}', 'Sure: {"picks":[{"key":"m0","why":"chapter on diagonalisation"},{"key":"l1","why":"past exam"},{"key":"zz","why":"made up"}]}'];
  const result = await findMaterial({ topic: 'diagonalisation' }, {
    courses: async () => [{ id: 7, name: 'Algèbre linéaire', short: 'ALG' }, { id: 8, name: 'Mécanique', short: 'MECA' }],
    contents: async (id) => { assert.equal(id, 7); return [{ name: 'Ch. 3', modules: [{ name: 'Cours', contents: [{ type: 'file', filename: 'diag.pdf', fileurl: 'https://learning.devinci.fr/webservice/pluginfile.php/1/diag.pdf' }] }] }]; },
    leo: async (id) => leoTree[id],
    ask: async (p) => { prompts.push(p); return answers.shift(); },
    year: 2,
  });
  assert.equal(prompts.length, 2, 'exactly two cheap calls');
  assert.match(prompts[0], /7: Algèbre linéaire/);
  assert.match(prompts[1], /m0: Algèbre linéaire › Ch\. 3 › Cours › diag\.pdf/);
  assert.deepEqual(result.picks.map((p) => p.key), ['m0', 'l1']);
  const out = formatPicks(result);
  assert.match(out, /school_read_file url=https:\/\/learning\.devinci\.fr\/webservice\/pluginfile\.php\/1\/diag\.pdf course=ALG/);
  assert.match(out, /school_past_exams_read fileId=x1/);
});

test('finder: works without LeoData', async () => {
  const { findMaterial } = require('../src/finder.cjs');
  const r = await findMaterial({ topic: 't' }, {
    courses: async () => [{ id: 1, name: 'C' }], contents: async () => [],
    leo: async () => { throw new Error('Not signed in'); }, ask: async () => '{"courseIds":[1],"leoFolderIds":[]}', year: 2,
  });
  assert.deepEqual(r.picks, []);
});

test('Moodle contents hide video sections, video activities and their handouts', () => {
  const { withoutVideos } = require('../src/moodle.cjs');
  const out = withoutVideos([
    { name: 'Vidéos - Chapitre 1 : Séries', modules: [{ name: '01 Fiche PDF', modname: 'resource' }] },
    { name: '- Vidéo 4 : Critère de comparaison', modules: [{ name: '04 Fiche PDF', modname: 'resource' }] },
    { name: 'Cours', modules: [
      { name: 'Vidéo 06 Le critère', modname: 'url' },
      { name: 'Lecture', modname: 'kalvidres' },
      { name: 'Slides', modname: 'resource', contents: [{ type: 'file', filename: 'a.pdf', mimetype: 'application/pdf' }, { type: 'file', filename: 'b.mp4', mimetype: 'video/mp4' }] },
    ] },
  ]);
  assert.deepEqual(out.map((s) => s.name), ['Cours']);
  assert.deepEqual(out[0].modules.map((m) => m.name), ['Slides']);
  assert.deepEqual(out[0].modules[0].contents.map((c) => c.filename), ['a.pdf']);
});

test('csharp: output comparison ignores line endings and trailing blanks, reports the first difference', () => {
  const { compare } = require('../src/csharp.cjs');
  assert.equal(compare('26\n12.5', '26  \r\n12.5\r\n\r\n'), null);
  assert.deepEqual(compare('26\n12.5', '338\r\n12.5'), { line: 1, expected: '26', got: '338' });
  assert.deepEqual(compare('a\nb', 'a'), { line: 2, expected: 'b', got: null });
});

test('csharp: learner code replaces the marker line and compile errors map back to it', () => {
  const { assemble, parseErrors } = require('../src/csharp.cjs');
  const a = assemble('class Program\n{\n// @student\n    static void Main() {}\n}', 'static int F()\n{\n    int x = 3\n}');
  assert.equal(a.start, 3);
  assert.match(a.source, /static int F\(\)/);
  assert.throws(() => assemble('class P {}', 'x'), /@student/);
  const out = 'C:\p\Program.cs(5,14): error CS1002: ; expected [C:\p\Exercise.csproj]\nC:\p\Program.cs(5,14): error CS1002: ; expected [C:\p\Exercise.csproj]\nC:\p\Program.cs(8,1): error CS0103: nope [C:\p\Exercise.csproj]';
  assert.deepEqual(parseErrors(out, a), [
    { line: 3, column: 14, code: 'CS1002', message: '; expected', hidden: false },
    { line: null, column: 1, code: 'CS0103', message: 'nope', hidden: true },
  ]);
});

test('ics: C# and SQL courses are supported, other computer-science courses are not', () => {
  const cal = (summary) => parseIcs(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', `SUMMARY:${summary}`, 'DTSTART:20261120T081500', 'DTEND:20261120T094500', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'))[0];
  assert.equal(cal('[MESIIN230226]Algorithmique & POO [TP]X').coding, false);
  assert.equal(cal('[MESIIN230226]Algorithmique & POO [TP]X').csharp, true);
  assert.equal(cal('[MESIIN230426]Structures de données [TD]X').csharp, true);
  assert.equal(cal('[MESIIN230426]Structures de données [TD]X').coding, false);
  assert.equal(cal('[MESIIN230526]Conception de bases de données [TD]X').sql, true);
  assert.equal(cal('[MESIIN230526]Conception de bases de données [TD]X').coding, false);
  assert.equal(cal('[MESIIN240426]Complexité [TD]X').coding, true);
  assert.equal(cal('[MESIMA110225]Algèbre [CM]X').coding, false);
});

test('sql: rows compared with the reference, order-free unless asked, errors and runaway queries caught', async () => {
  const { runSql } = require('../src/sql.cjs');
  const base = { schema: 'CREATE TABLE e(id INTEGER PRIMARY KEY, name TEXT, dept TEXT);', tests: [{ data: "INSERT INTO e VALUES (1,'a;b','x'),(2,'b','y'),(3,'c','x');" }], reference: "SELECT name FROM e WHERE dept = 'x'" };
  let r = await runSql({ ...base, code: "-- names; in x\nSELECT name FROM e WHERE dept='x' ORDER BY name DESC;" });
  assert.equal(r.passed, 1);
  r = await runSql({ ...base, ordered: true, code: "SELECT name FROM e WHERE dept='x' ORDER BY name DESC" });
  assert.equal(r.tests[0].status, 'wrong');
  r = await runSql({ ...base, code: 'SELEC name FROM e' });
  assert.equal(r.tests[0].status, 'crash');
  r = await runSql({ ...base, timeLimitMs: 500, code: 'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c) SELECT count(*) FROM c' });
  assert.equal(r.tests[0].status, 'timeout');
  r = await runSql({ ...base, reference: "UPDATE e SET dept='x'", check: 'SELECT id, dept FROM e', code: "UPDATE e SET dept = 'x' WHERE dept <> 'x';" });
  assert.equal(r.passed, 1);
});
