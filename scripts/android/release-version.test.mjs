import assert from 'node:assert/strict';
import test from 'node:test';
import {releaseVersion} from './release-version.mjs';

test('first run in the rebuilt repository continues the prior run sequence', () => {
  assert.deepEqual(releaseVersion('1', 20), {
    versionName: '1.0.21',
    versionCode: 10021,
  });
  assert.deepEqual(releaseVersion('21', 0), releaseVersion('1', 20));
});

test('invalid offsets and run numbers fail before building the APK', () => {
  for (const [run, offset] of [['0', 20], ['1.5', 20], ['1', -1], ['1', '20'], ['1', 2100000000]]) {
    assert.throws(() => releaseVersion(run, offset), /Android release version/);
  }
});
