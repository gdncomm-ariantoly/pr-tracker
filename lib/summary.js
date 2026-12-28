/** The "what needs me" numbers above the list. */
import { badgeFor } from '../lib/refresh.js'

/** @param {import('../lib/github.js').Snapshot | null} snapshot */
export function summarize(snapshot) {
  const mine = snapshot?.mine ?? []
  const count = (/** @type {(pr: (typeof mine)[number]) => boolean} */ test) => mine.filter(test).length
  return /** @type {const} */ ([
    { label: 'Waiting for my review', tab: 'toReview', tone: 'accent', count: Number(badgeFor(snapshot)) || 0 },
    { label: 'My PRs with unfixed comments', tab: 'mine', tone: 'warn', count: count((pr) => pr.counts.pending > 0) },
    { label: 'Changes requested', tab: 'mine', tone: 'bad', count: count((pr) => pr.reviewDecision === 'CHANGES_REQUESTED') },
    { label: 'Failing builds', tab: 'mine', tone: 'bad', count: count((pr) => pr.build?.state === 'failure') },
  ])
}
