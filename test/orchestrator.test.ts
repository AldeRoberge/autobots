import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { isNoteComment, parseGrep, proposeFromNotes, similarity, triage } from '../src/orchestrator.ts';
import type { Task } from '../src/types.ts';
import { cleanup, DEMO_FILES, git, harness, makeRepo, sandbox } from './kit.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 29);
let n = 0;
const task = (o: Partial<Task>): Task => {
  const prompt = o.prompt ?? o.title ?? 'Add a dark mode toggle to the settings page';
  return { id: `t${++n}`, key: `k${n}`, repo: 'demo', title: o.title ?? prompt.split('\n')[0]!, prompt, priority: 2, source: 'file', status: 'queued', attempts: [], created: NOW - DAY, updated: NOW, blockedCount: 0, ...o };
};
const rules = (ts: Task[]) => Object.fromEntries(triage(ts, { now: NOW }).map((d) => [d.id, `${d.action}:${d.rule}`]));

describe('triage', () => {
  test('vague, bloated, sweeping and stale auto tasks are cancelled; a clear one stays', () => {
    const ok = task({});
    const vague = task({ title: 'Improve the code', prompt: 'Improve the code' });
    const one = task({ prompt: 'Fix' });
    const big = task({ prompt: 'Do these\n' + Array.from({ length: 13 }, (_, i) => `- item ${i}`).join('\n') });
    const sweep = task({ prompt: 'Rewrite the whole app in Rust please' });
    const old = task({ prompt: 'Add an export button to the report page', created: NOW - 40 * DAY });
    const r = rules([ok, vague, one, big, sweep, old]);
    assert.equal(r[ok.id], undefined);
    assert.equal(r[vague.id], 'cancel:vague');
    assert.equal(r[one.id], 'cancel:vague');
    assert.equal(r[big.id], 'cancel:bloated');
    assert.equal(r[sweep.id], 'cancel:bloated');
    assert.equal(r[old.id], 'cancel:stale');
  });
  test('your own tasks are flagged, never cancelled; started, retried and running ones are left alone', () => {
    const mine = task({ source: 'manual', prompt: 'Improve the code' });
    const started = task({ prompt: 'Fix', attempts: [{ n: 1, engine: 'x', startedAt: NOW }] });
    const retried = task({ prompt: 'Fix', epoch: 0 });
    const running = task({ prompt: 'Fix', status: 'running' });
    const r = rules([mine, started, retried, running]);
    assert.deepEqual(r, { [mine.id]: 'flag:vague' });
  });
  test('duplicates: the higher priority, then older, stays', () => {
    const a = task({ prompt: 'Add a dark mode toggle to the settings page', priority: 2, created: NOW - 2 * DAY });
    const b = task({ prompt: 'Add a dark mode toggle to the settings page.', priority: 1 });
    const c = task({ prompt: 'Add a dark mode toggle to the settings page', repo: 'other' });
    assert.deepEqual(rules([a, b, c]), { [a.id]: 'cancel:duplicate' });
    assert.ok(similarity('Add dark mode toggle', 'add DARK mode toggle!') === 1);
  });
  test('a flood of auto-found tasks keeps the best 15', () => {
    const many = Array.from({ length: 18 }, (_, i) => task({ prompt: `Handle ${['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'theta', 'iota', 'kappa', 'lambda', 'omicron', 'sigma', 'omega', 'apple', 'cherry', 'banana', 'mango', 'grape'][i]} input`, created: NOW - i * 1000 }));
    const r = rules(many);
    assert.deepEqual(Object.values(r), ['cancel:flood', 'cancel:flood', 'cancel:flood']);
  });
});

describe('discovery', () => {
  test('only real comments count, not strings; tests and vendored files are skipped', () => {
    assert.equal(isNoteComment('// TODO: handle empty input'), true);
    assert.equal(isNoteComment('x = 1  # FIXME later'), true);
    assert.equal(isNoteComment("const re = '// TODO';"), false);
    const notes = parseGrep(['src/a.ts:3:// TODO one', 'src/a.ts:9:  /* FIXME two */', 'test/a.test.ts:1:// TODO skip', 'node_modules/x/i.js:1:// TODO skip', 'src/b.ts:2:log("TODO")'].join('\n'));
    assert.deepEqual(notes.map((x) => `${x.file}:${x.line}`), ['src/a.ts:3', 'src/a.ts:9']);
    // Other people's code inside a project (Unity plugin assets, third-party folders) is not the project's TODO.
    const foreign = parseGrep([
      'AGX-Unity/Assets/Plugins/Febucci/Text Animator/Scripts/A.cs:1:// TODO skip',
      'AGX-Unity/Assets/Plugins/GooglePlayPlugins/com.google.a/B.cs:2:// FIXME skip',
      'src/CL-Unity/Assets/ThirdParty/C.cs:3:// TODO skip',
      'src/Assets/Third Party/D.cs:3:// TODO skip',
      'src/Game/Player.cs:4:// TODO keep',
    ].join('\n'));
    assert.deepEqual(foreign.map((x) => x.file), ['src/Game/Player.cs']);
  });
  test('one suggestion per file with 3+ notes or any FIXME', () => {
    const p = proposeFromNotes([
      { file: 'a.ts', line: 1, text: '// TODO x' },
      { file: 'b.ts', line: 1, text: '// TODO x' },
      { file: 'b.ts', line: 2, text: '// TODO y' },
      { file: 'c.ts', line: 5, text: '// FIXME z' },
    ]);
    assert.deepEqual(p.map((x) => x.file), ['c.ts']);
    assert.match(p[0]!.prompt, /line 5: \/\/ FIXME z/);
  });

  const sb = sandbox();
  after(() => cleanup(sb));
  test('a pass suggests inbox tasks from the default branch once, and cancels a vague task-file item', async () => {
    const demo = makeRepo(sb, 'demo', { ...DEMO_FILES, 'src/app.js': '// FIXME: crashes on empty input\nexport const x = 1;\n' });
    const hx = await harness(sb, [demo.origin]);
    try {
      hx.store.mutate((s) => void (s.paused = true));
      const vague = hx.runner.add({ repo: 'demo', prompt: 'Cleanup', source: 'file', key: 'file:demo:x' })!;
      const r = await hx.runner.orchestrate();
      assert.equal(r.suggested, 1);
      const s = hx.store.state.tasks.find((t) => t.source === 'todo')!;
      assert.equal(s.status, 'inbox');
      assert.match(s.title, /src\/app\.js/);
      assert.equal(hx.taskOf(vague.id).status, 'cancelled');
      assert.match(hx.taskOf(vague.id).note!, /orchestrator \(vague\)/);
      // The same file is never suggested twice.
      assert.equal((await hx.runner.orchestrate()).suggested, 0);
      // A retried task is yours from then on.
      hx.runner.retry(hx.taskOf(vague.id));
      await hx.runner.orchestrate();
      assert.equal(hx.taskOf(vague.id).status, 'queued');
      git(demo.path, 'status');
    } finally {
      await hx.close();
    }
  });
});
