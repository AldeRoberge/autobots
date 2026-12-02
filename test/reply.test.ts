import './identity.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, test } from 'node:test';
import { REPLIES_DIR, askJson, createGoal, intakeTask } from '../src/brain.ts';
import { Ops } from '../src/ops.ts';
import { ReplyError, extractJson, extractList, extractObject } from '../src/reply.ts';
import type { Runner } from '../src/runner.ts';
import type { Repo, State } from '../src/types.ts';

// The "Add a README to every repo that lacks one" goal failed with "reply JSON did not parse" on every
// repo that needed a README: the plan's "prompt" field held a README draft, and models write those with
// real line breaks, quoted section names and markdown escapes inside the JSON string. These are the
// shapes such replies take.
const fence = '```';
const README_PLAN = `${fence}json
{
  "applies": true,
  "reason": "The repo has no README.md.",
  "title": "Add README.md",
  "prompt": "Create README.md at the repo root with this content:

${fence}markdown
# VVD

Static site for VVD. Open \`index.html\` or run:

${fence}bash
npm start
${fence}
${fence}

Confirm the file exists and renders."
}
${fence}`;

const plan = (text: unknown) => extractObject<{ applies: unknown; reason?: string; title?: string; prompt?: string }>(text, ['applies']);

describe('replies that broke goal planning', () => {
  test('real line breaks and code fences inside a string', () => {
    const p = plan(README_PLAN);
    assert.equal(p.applies, true);
    assert.equal(p.title, 'Add README.md');
    // The draft survives intact, fences and all: nothing inside the string is stripped.
    assert.match(p.prompt!, /^Create README\.md at the repo root with this content:\n\n```markdown\n# VVD\n/);
    assert.match(p.prompt!, /```bash\nnpm start\n```\n```\n\nConfirm/);
  });

  test('quoted words inside a string that were not escaped', () => {
    const p = plan('{"applies":true,"reason":"No README.","title":"Add README","prompt":"Create README.md with sections "Overview", "Setup" and "Usage". Mention the "priority" badge: it is the main feature."}');
    assert.equal(p.prompt, 'Create README.md with sections "Overview", "Setup" and "Usage". Mention the "priority" badge: it is the main feature.');
    assert.equal(p.reason, 'No README.');
  });

  test('markdown and shell escapes JSON does not have', () => {
    const p = plan(String.raw`{"applies":true,"reason":"It\'s missing.","prompt":"Add a \# Usage section and document \_config.yml"}`);
    assert.equal(p.reason, "It's missing.");
    assert.equal(p.prompt, 'Add a # Usage section and document _config.yml');
  });

  test('a trailing comma and Python literals', () => {
    assert.deepEqual(plan('{"applies": True, "reason": "x", "title": None,}'), { applies: true, reason: 'x', title: null });
    assert.deepEqual(extractList('[{"i":0,"value":7,},]'), [{ i: 0, value: 7 }]);
  });

  test('a // comment the model added', () => {
    assert.deepEqual(plan('{\n  "applies": false, // already has one\n  "reason": "README.md exists"\n}'), { applies: false, reason: 'README.md exists' });
  });

  test('a <think> block before the fenced answer', () => {
    assert.equal(plan(`<think>The repo has no README, so {"applies": true}.</think>\n${README_PLAN}`).title, 'Add README.md');
  });

  test('a JSON example inside the README draft is not mistaken for the answer', () => {
    const reply = '{"applies":true,"reason":"none","title":"Add README","prompt":"Write README.md. Show the config:\n{\n  \\"port\\": 3000\n}\nand the "Usage" section."}';
    assert.deepEqual(Object.keys(plan(reply)), ['applies', 'reason', 'title', 'prompt']);
  });

  test('a plan with an empty list field is the plan, not an empty list', () => {
    assert.deepEqual(plan('{"applies":true,"files":[],"prompt":"add it"}'), { applies: true, files: [], prompt: 'add it' });
  });
});

describe('what still fails, with a clear reason', () => {
  test('a reply cut off mid-string is an error, never a partial plan or an inner object', () => {
    const cut = '{"applies":true,"title":"Add README","prompt":"Create README.md:\n{\\"name\\": \\"vvd\\"}\n## Setup\nRun npm i and th';
    assert.throws(() => plan(cut), /did not parse: it was cut off after \d+ characters/);
    assert.throws(() => extractList(cut), /cut off/);
  });

  test('broken structure is not guessed at', () => {
    assert.throws(() => plan('{"applies": true "reason": "missing comma"}'), /did not parse/);
    assert.throws(() => plan("{'applies': true}"), /did not parse/);
  });

  test('an object without the required field', () => {
    assert.throws(() => plan('{"ok":true}'), /no "applies"/);
  });

  test('the error keeps the whole raw reply', () => {
    try {
      plan('Sure! {"applies": true, "prompt": "never closed');
      assert.fail('should throw');
    } catch (e) {
      assert.ok(e instanceof ReplyError);
      assert.equal(e.raw, 'Sure! {"applies": true, "prompt": "never closed');
    }
  });
});

describe('valid JSON is read exactly as JSON.parse reads it', () => {
  const tricky = {
    a: 'quotes " inside, a colon: here, commas, and "a": "fake key"',
    b: ['x", "y', '}', ']', '{', '\\', '\n\t'],
    c: { 'k"ey': [1, -2.5e3, true, false, null], empty: {}, list: [] },
    d: 'True False None // not a comment',
    e: 'é ☃ \u0001',
  };
  for (const indent of [0, 2]) {
    test(`indent ${indent}`, () => {
      const text = JSON.stringify(tricky, null, indent);
      assert.deepEqual(extractJson(text), tricky);
      assert.deepEqual(extractJson(`Here you go:\n${fence}json\n${text}\n${fence}`), tricky);
    });
  }
});

/** A runner with fake providers that answer from `replies` in turn, and a real data folder. */
function fakeRunner(replies: string[]) {
  const home = mkdtempSync(join(tmpdir(), 'autobots-reply-'));
  const state = { tasks: [], ideas: [], goals: [], scouting: true, paused: false, scoutedAt: {} } as unknown as State;
  const logs: string[] = [];
  const asked: { prefer: number | undefined; user: string }[] = [];
  const added: { prompt: string }[] = [];
  const providers = ['groq', 'mistral'];
  const r = {
    store: { state, mutate: (fn: (s: State) => void) => fn(state) },
    ops: new Ops(),
    log: { add: (_level: string, msg: string) => logs.push(msg) },
    cfg: { home, planners: 1, repos: {} },
    repos: [{ name: 'VVD', path: '/nonexistent/VVD', defaultBranch: 'main', hasOrigin: false } as unknown as Repo],
    add: (t: { prompt: string }) => (added.push(t), { id: 'task1' }),
    registry: {
      unavailable: () => null,
      chat: async (msgs: { content: string }[], _t: unknown, _s: unknown, _n: unknown, prefer: number | undefined) => {
        asked.push({ prefer, user: msgs[1]!.content });
        const reply = replies.shift() ?? '';
        return { message: { content: reply }, provider: providers[(prefer ?? 0) % providers.length]! };
      },
    },
  } as unknown as Runner;
  return { r, home, state, logs, asked, added };
}

describe('askJson', () => {
  const homes: string[] = [];
  after(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));

  it('saves and logs a reply that does not parse, then asks the next provider once more', async () => {
    const { r, home, logs, asked } = fakeRunner(['{"applies":true,"prompt":"cut', '{"applies":false,"reason":"fine"}']);
    homes.push(home);
    const { value, provider } = await askJson(r, 'goal plan for VVD', 'sys', 'user', AbortSignal.timeout(5000), 0, (t) => extractObject<{ applies: boolean }>(t, ['applies']));
    assert.deepEqual(value, { applies: false, reason: 'fine' });
    assert.equal(provider, 'mistral');
    assert.deepEqual(asked.map((a) => a.prefer), [0, 1]);
    assert.match(asked[1]!.user, /Your previous reply could not be read \(reply JSON did not parse: it was cut off/);
    const files = readdirSync(join(home, REPLIES_DIR));
    assert.equal(files.length, 1);
    assert.match(files[0]!, /goal_plan_for_VVD-groq\.txt$/);
    const saved = readFileSync(join(home, REPLIES_DIR, files[0]!), 'utf8');
    assert.match(saved, /^label: goal plan for VVD\nprovider: groq\nerror: reply JSON did not parse: it was cut off/);
    assert.ok(saved.endsWith('\n\n{"applies":true,"prompt":"cut'), 'the whole raw reply is kept');
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /groq sent a reply that could not be read .* saved as replies\/.*: \{"applies":true,"prompt":"cut/);
  });

  it('gives up after two tries, naming both providers', async () => {
    const { r, home } = fakeRunner(['{"applies":', 'no json at all']);
    homes.push(home);
    await assert.rejects(askJson(r, 'x', 's', 'u', AbortSignal.timeout(5000), 0, (t) => extractObject(t, ['applies'])), /^ReplyError: no JSON in reply \(groq, then mistral\)$/);
    assert.equal(readdirSync(join(home, REPLIES_DIR)).length, 2);
  });

  it('plans the README goal from a reply with line breaks in its prompt', async () => {
    const { r, home, state, added } = fakeRunner([README_PLAN]);
    homes.push(home);
    const goal = createGoal(r, 'Add a README to every repo that lacks one');
    for (let i = 0; i < 200 && goal.status === 'planning'; i++) await new Promise((res) => setTimeout(res, 10));
    assert.deepEqual(goal.items, [{ repo: 'VVD', state: 'task', reason: 'The repo has no README.md.', taskId: 'task1' }]);
    assert.match(added[0]!.prompt, /^Add README\.md\n\nCreate README\.md at the repo root/);
    assert.equal(state.goals.length, 1);
  });

  it('reads "applies": "false" as false', async () => {
    const { r, home, added } = fakeRunner(['{"applies":"false","reason":"has one","prompt":"x"}']);
    homes.push(home);
    const goal = createGoal(r, 'Add a README');
    for (let i = 0; i < 200 && goal.status === 'planning'; i++) await new Promise((res) => setTimeout(res, 10));
    assert.equal(goal.items[0]!.state, 'skipped');
    assert.equal(added.length, 0);
  });
});

describe('intakeTask: one project, with questions back', () => {
  const homes: string[] = [];
  after(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));
  const sig = () => AbortSignal.timeout(5000);

  it('asks the owner when the model says the request is unclear', async () => {
    const { r, home, added } = fakeRunner(['{"ready":false,"questions":["Which page?","Dark or light?","a","b"]}']);
    homes.push(home);
    const out = await intakeTask(r, { repo: 'VVD', text: 'Make it nicer' }, sig());
    assert.deepEqual(out, { questions: ['Which page?', 'Dark or light?', 'a'] });
    assert.equal(added.length, 0, 'nothing is queued until the questions are answered');
  });

  it('queues the task once the questions are answered, and never asks twice', async () => {
    const { r, home, added, asked } = fakeRunner(['{"ready":false,"questions":["Still unsure?"],"title":"Polish the home page","prompt":"Restyle index.html"}']);
    homes.push(home);
    const out = await intakeTask(r, { repo: 'VVD', text: 'Make it nicer', answers: [{ q: 'Which page?', a: 'the home page' }] }, sig());
    assert.deepEqual(out, { id: 'task1', title: undefined, asked: true });
    assert.match(added[0]!.prompt, /^Polish the home page\n\nRestyle index\.html/);
    assert.match(asked[0]!.user, /Q: Which page\?\nA: the home page/);
  });

  it('queues a clear request straight away', async () => {
    const { r, home, added } = fakeRunner(['{"ready":true,"title":"Add a LICENSE","prompt":"Create LICENSE (MIT)."}']);
    homes.push(home);
    const out = await intakeTask(r, { repo: 'VVD', text: 'add a license' }, sig());
    assert.ok('id' in out && !out.asked);
    assert.match(added[0]!.prompt, /^Add a LICENSE\n\nCreate LICENSE/);
  });

  it('"skip" queues exactly what was written without asking a model', async () => {
    const { r, home, added, asked } = fakeRunner([]);
    homes.push(home);
    await intakeTask(r, { repo: 'VVD', text: 'Fix the footer\nit overlaps', skip: true }, sig());
    assert.equal(asked.length, 0);
    assert.equal(added[0]!.prompt, 'Fix the footer\n\nFix the footer\nit overlaps');
  });

  it('queues as written when the model cannot be read, and for an unknown project it refuses', async () => {
    const { r, home, added, logs } = fakeRunner(['nonsense', 'still nonsense']);
    homes.push(home);
    const out = await intakeTask(r, { repo: 'VVD', text: 'Fix the footer' }, sig());
    assert.ok('id' in out);
    assert.match(added[0]!.prompt, /Fix the footer/);
    assert.ok(logs.some((l) => /queued it as written/.test(l)));
    await assert.rejects(intakeTask(r, { repo: 'nope', text: 'x' }, sig()), /unknown project/);
  });
});
