import assert from 'node:assert/strict';
import test from 'node:test';

import { fuzzyMatch } from '../lib/utils.ts';

void test('fuzzyMatch ignores accents, case and gaps', () => {
  assert.equal(fuzzyMatch('Đỗ Văn', ''), true);
  assert.equal(fuzzyMatch('Đỗ Văn', 'do van'), true);
  assert.equal(fuzzyMatch('Đỗ Văn', 'DV'), true);
  assert.equal(fuzzyMatch('Đỗ Văn', 'vd'), false);
  assert.equal(fuzzyMatch('Đỗ Văn', 'nguyen'), false);
});
