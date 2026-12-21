import assert from 'node:assert/strict';
import test from 'node:test';

import { clanPath, parseAppRoute, rootPath } from '../lib/clan-api.ts';

void test('parseAppRoute maps root, tab and clan paths', () => {
  assert.deepEqual(parseAppRoute('/'), { kind: 'home' });
  assert.deepEqual(parseAppRoute('/root'), { kind: 'root', tab: 'clans' });
  assert.deepEqual(parseAppRoute('/root/accounts/'), {
    kind: 'root',
    tab: 'accounts',
  });
  assert.deepEqual(parseAppRoute('/root/agents'), {
    kind: 'root',
    tab: 'agents',
  });
  assert.deepEqual(parseAppRoute('/root/nope'), { kind: 'home' });
  assert.deepEqual(parseAppRoute(rootPath({ tab: 'clan', clanId: 'a b' })), {
    kind: 'root',
    tab: 'clan',
    clanId: 'a b',
  });
  assert.deepEqual(parseAppRoute('/root/clan/x'), { kind: 'home' });
  assert.deepEqual(parseAppRoute(clanPath('a b')), {
    kind: 'clan',
    clanId: 'a b',
  });
  assert.deepEqual(parseAppRoute('/clan'), { kind: 'home' });
  assert.deepEqual(parseAppRoute('/clan/%E0%A4%A'), { kind: 'home' });
  assert.deepEqual(parseAppRoute('/clan/x/y'), { kind: 'home' });
});
