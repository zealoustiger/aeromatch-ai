/**
 * Rank listings for the browse pages: posts by real members first, then demo and
 * imported ones. Inside each group fuller listings lead, and input order (newest
 * first) breaks ties.
 */
export function rankMemberFirst<T>(
  items: T[],
  isMemberPost: (item: T) => boolean,
  score: (item: T) => number = () => 0
): T[] {
  return items
    .map((item, i) => ({ item, i, member: isMemberPost(item) ? 1 : 0, score: score(item) }))
    .sort((a, b) => b.member - a.member || b.score - a.score || a.i - b.i)
    .map((x) => x.item)
}
