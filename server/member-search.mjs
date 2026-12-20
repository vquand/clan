// Accent-insensitive like lib/utils.ts foldText; the server cannot import that TypeScript file.
function fold(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSubsequence(needle, haystack) {
  let found = 0;
  for (const char of haystack) {
    if (char === needle[found]) found += 1;
    if (found === needle.length) return true;
  }
  return needle.length === 0;
}

/**
 * Lower is better: 0 exact name, 1 name contains the query, 2 every query
 * word starts a name word, 3 the query letters appear in order. null: no match.
 */
function score(member, query) {
  const words = query.split(' ');
  let best = null;
  for (const name of [member.fullName, member.familiarName]) {
    const text = fold(name);
    if (!text) continue;
    const nameWords = text.split(' ');
    const rank =
      text === query
        ? 0
        : text.includes(query)
          ? 1
          : words.every((word) =>
                nameWords.some((part) => part.startsWith(word)),
              )
            ? 2
            : isSubsequence(query.replaceAll(' ', ''), text.replaceAll(' ', ''))
              ? 3
              : null;
    if (rank !== null && (best === null || rank < best)) best = rank;
  }
  return best;
}

/** Members matching `query` by full or familiar name, best match first. */
export function searchMembers(members, query, limit = 20) {
  const folded = fold(query);
  if (!folded) return members.slice(0, limit);
  return members
    .map((member) => ({ member, rank: score(member, folded) }))
    .filter((item) => item.rank !== null)
    .sort(
      (a, b) =>
        a.rank - b.rank || a.member.fullName.localeCompare(b.member.fullName),
    )
    .slice(0, limit)
    .map((item) => item.member);
}
