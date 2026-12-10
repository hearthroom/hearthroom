import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSelfHostUpgrade } from './self-host-migrations.mjs';
import { providerValueFields } from './provider-value-cutover.mjs';

const counts = (oldCards = 0) => providerValueFields.map(field => ({
  field,
  expected: field === 'cards.provider' ? oldCards : 0,
}));

test('runs the value cutover between the two sets of D1 migrations', () => {
  const steps = [];
  let current = counts(1);
  runSelfHostUpgrade({
    apply: stage => steps.push(stage),
    counts: () => current,
    cutover: plan => {
      steps.push(plan);
      current = counts();
    },
  });
  assert.deepEqual(steps, ['through-0186', counts(1), 'after-0186']);
});

test('skips the value write on an already converted database', () => {
  const steps = [];
  runSelfHostUpgrade({
    apply: stage => steps.push(stage),
    counts: () => counts(),
    cutover: () => assert.fail('already converted'),
  });
  assert.deepEqual(steps, ['through-0186', 'after-0186']);
});

test('leaves later migrations pending when the value cutover fails', () => {
  const steps = [];
  assert.throws(() => runSelfHostUpgrade({
    apply: stage => steps.push(stage),
    counts: () => counts(1),
    cutover: () => { throw new Error('value cutover failed'); },
  }), /value cutover failed/);
  assert.deepEqual(steps, ['through-0186']);
});

test('leaves later migrations pending when a declined value write exits successfully', () => {
  const steps = [];
  assert.throws(() => runSelfHostUpgrade({
    apply: stage => steps.push(stage),
    counts: () => counts(1),
    cutover: () => {},
  }), /Provider values remain/);
  assert.deepEqual(steps, ['through-0186']);
});

test('does not proceed if the value query has missing or duplicate columns', () => {
  const steps = [];
  assert.throws(() => runSelfHostUpgrade({
    apply: stage => steps.push(stage),
    counts: () => [...counts().slice(0, -1), counts()[0]],
    cutover: () => assert.fail('incomplete counts'),
  }), /Incomplete provider value counts/);
  assert.deepEqual(steps, ['through-0186']);
});
