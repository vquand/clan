import assert from 'node:assert/strict';
import test from 'node:test';

import { searchMembers } from '../server/member-search.mjs';

const members = [
  { id: '1', fullName: 'Đỗ Văn Tiến', familiarName: 'Ông Tiến' },
  { id: '2', fullName: 'Đỗ Văn Tiền' },
  { id: '3', fullName: 'Nguyễn Thị Lan' },
  { id: '4', fullName: 'Đỗ Thị Tiên Dung' },
];
const names = (query: string, limit?: number) =>
  searchMembers(members, query, limit).map(
    (member: { fullName: string }) => member.fullName,
  );

void test('searchMembers ignores accents and ranks closer names first', () => {
  // Exact (accent-folded) names beat substrings, then word prefixes, then letter order.
  assert.deepEqual(names('do van tien'), ['Đỗ Văn Tiến', 'Đỗ Văn Tiền']);
  assert.deepEqual(names('ĐỖ VĂN TIỀN'), ['Đỗ Văn Tiến', 'Đỗ Văn Tiền']);
  assert.deepEqual(names('tien'), [
    'Đỗ Thị Tiên Dung',
    'Đỗ Văn Tiến',
    'Đỗ Văn Tiền',
  ]);
  assert.deepEqual(names('do tien'), [
    'Đỗ Thị Tiên Dung',
    'Đỗ Văn Tiến',
    'Đỗ Văn Tiền',
  ]);
  assert.deepEqual(names('ntl'), ['Nguyễn Thị Lan']);
  assert.deepEqual(names('ong tien'), ['Đỗ Văn Tiến']);
  assert.deepEqual(names('xyz'), []);
});

void test('searchMembers with no query lists members up to the limit', () => {
  assert.equal(names('').length, 4);
  assert.deepEqual(names('  ', 2), ['Đỗ Văn Tiến', 'Đỗ Văn Tiền']);
});
