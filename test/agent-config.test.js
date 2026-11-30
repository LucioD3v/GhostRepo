// The custom agents in .kiro/agents/ are configuration, and configuration can rot:
// a renamed steering file, a tool added "just for now". This checks the pieces that
// must stay true for `transform-reviewer` to be the read-only reviewer it claims to be.
//
// It checks the file against the documented schema and the repository. It does not
// start the agent: that needs a live Kiro session.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const agentsDir = path.join(root, '.kiro', 'agents');
const agentFile = path.join(agentsDir, 'transform-reviewer.json');
const agent = JSON.parse(fs.readFileSync(agentFile, 'utf8'));
const rules = agent.permissions.rules;

const matches = (capability, effect) =>
  rules.filter((r) => r.capability === capability && r.effect === effect).flatMap((r) => r.match);

test('transform-reviewer is named after its file and has a description', () => {
  assert.equal(agent.name, 'transform-reviewer');
  assert.ok(agent.description.length > 40);
});

test('its prompt file exists and is referenced relative to the agent file', () => {
  assert.match(agent.prompt, /^file:\/\/\.\//);
  const rel = agent.prompt.replace('file://', '');
  assert.ok(fs.existsSync(path.resolve(agentsDir, rel)), `${rel} is missing`);
});

test('every resource it loads exists', () => {
  for (const r of agent.resources) {
    const rel = r.replace('file://', '');
    assert.ok(fs.existsSync(path.join(root, rel)), `${rel} is missing`);
  }
  for (const needed of ['zero-breaking-logic.md', 'web-security.md']) {
    assert.ok(agent.resources.some((r) => r.endsWith(needed)), `${needed} must be loaded`);
  }
});

test('it is read-only: no write tool, writes denied', () => {
  assert.deepEqual([...agent.tools].sort(), ['read', 'shell']);
  assert.ok(matches('fs_write', 'deny').includes('**'), 'all file writes must be denied');
  assert.equal(matches('fs_write', 'allow').length, 0, 'no file write may be allowed');
});

test('shell is limited to reading the repository and running the tests', () => {
  const allowed = matches('shell', 'allow');
  assert.ok(allowed.length > 0);
  for (const pattern of allowed) {
    assert.match(pattern, /^(git (status|diff|log|show)|npm test|node --test)/, `unexpected allowed command: ${pattern}`);
  }
});

test('shell commands that change things or chain commands are denied', () => {
  const denied = matches('shell', 'deny');
  for (const must of ['git push *', 'git commit *', 'git reset *', 'npm install *', 'rm *', '*;*', '*&&*', '*|*', '*>*', '*--output*']) {
    assert.ok(denied.includes(must), `missing deny rule: ${must}`);
  }
  // A deny rule is only useful if no allow rule is broader than the thing denied.
  for (const pattern of matches('shell', 'allow')) {
    assert.ok(!denied.includes(pattern), `${pattern} is both allowed and denied`);
  }
});

test('it pulls in no outside capabilities', () => {
  assert.equal(agent.includeMcpJson, false);
  assert.equal(agent.includePowers, false);
  assert.equal(agent.mcpServers, undefined);
  assert.equal(agent.hooks, undefined);
});

test('its prompt covers the contract and ends with the verdict lines the hook uses', () => {
  const prompt = fs.readFileSync(path.resolve(agentsDir, agent.prompt.replace('file://', '')), 'utf8');
  for (const phrase of ['read-only', 'zero-breaking-logic.md', 'web-security.md', 'architecture.md', 'test/zero-breaking-logic.test.js', 'engine-properties', 'npm test']) {
    assert.ok(prompt.includes(phrase), `prompt should mention ${phrase}`);
  }
  assert.ok(prompt.includes('Zero Breaking Logic: OK'));
  assert.ok(prompt.includes('Zero Breaking Logic: VIOLATIONS (n)'));

  // The same sentence the Stop hook asks for, so the two reviewers answer alike.
  const hook = JSON.parse(fs.readFileSync(path.join(root, '.kiro', 'hooks', 'transform-safety-review.json'), 'utf8'));
  assert.ok(hook.hooks[0].action.prompt.includes('Zero Breaking Logic: OK'));
});

test('every skip reason the steering names is something the prompt can quote', () => {
  // The prompt tells the agent to use reasons "from the rule document". Make sure
  // that document still has the reasons the engine reports.
  const steering = fs.readFileSync(path.join(root, '.kiro', 'steering', 'zero-breaking-logic.md'), 'utf8');
  for (const reason of ['operand-types-unknown', 'nullish-idiom', 'global-scope', 'switch-case', 'dynamic-value-needs-review']) {
    assert.ok(steering.includes(reason), `steering lost the reason ${reason}`);
  }
});
