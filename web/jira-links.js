/** Which PRs mention a ticket. Shared by the server's tests and the page. */

/** @template {{title?: string, headRefName?: string}} P @param {string} key @param {P[]} prs @returns {P[]} */
export function linkedPRs(key, prs) {
  const mention = new RegExp(`(?<![A-Za-z0-9])${key}(?![0-9])`, 'i')
  return prs.filter((pr) => mention.test(pr.title ?? '') || mention.test(pr.headRefName ?? ''))
}
