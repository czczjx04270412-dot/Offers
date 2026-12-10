import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import test from 'node:test';
import { createApplicationRunner } from '../extension/application-runner.js';

test('a late checkpoint coalesces versions and acknowledges the terminal state only once', async () => {
  const writes = [];
  let acknowledgeFirst;
  const firstWrite = new Promise(resolve => { acknowledgeFirst = resolve; });
  const browser = { scripting: { async executeScript({ args }) {
    const [, , , path, method, body] = args;
    assert.equal(path, '/progress');
    assert.equal(method, 'PUT');
    writes.push(body.version);
    if (writes.length === 1) await firstWrite;
    return [{ result: { status: 200, data: body.version } }];
  } } };
  const runner = createApplicationRunner(browser, assert.fail, assert.fail);
  const task = { taskId: 'batch', ownerTabId: 7, backgroundAgent: true };
  const update = (version, state) => runner.update(task, { version, state, jobs: [] });
  update(1, 'running');
  update(2, 'running');
  update(3, 'finished');
  acknowledgeFirst();
  await turn();
  update(3, 'finished');
  await turn();
  assert.deepEqual(writes, [1, 3]);
});

test('a rejected field stays with technical recovery even when the page still exposes a field card', async () => {
  const calls = [];
  const browser = { scripting: { async executeScript({ args }) {
    calls.push(args[3]);
    return [{ result: { status: 200, data: 1 } }];
  } } };
  const runner = createApplicationRunner(browser, assert.fail, assert.fail);
  const task = { taskId: 'batch', ownerTabId: 7, backgroundAgent: true, profile: { name: '示例' } };
  runner.update(task, { version: 1, state: 'running', jobs: [{
    state: 'needs_attention', jobId: 'job', technicalBlocker: { field: 'education.0.school', outcome: 'still_blocked' },
    prompt: { kind: 'field', id: 'card', questions: [{ label: '姓名', type: 'text' }] },
  }] });
  await turn();
  assert.deepEqual(calls, ['/progress']);
});
