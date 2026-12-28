/** Sprint statistics from the tickets. Pure, so it runs under node --test. */

/** @typedef {import('./jira.js').Ticket} Ticket */

/** The active sprint first, then finished ones newest first, then planned ones. @param {Ticket[]} tickets */
export function sprintList(tickets) {
  const all = new Map(tickets.flatMap((t) => t.sprints).map((s) => [s.name, s]))
  const rank = (/** @type {{state: string}} */ s) => (s.state === 'active' ? 0 : s.state === 'future' ? 2 : 1)
  return [...all.values()].sort((a, b) => rank(a) - rank(b) || b.id - a.id)
}

const hours = (/** @type {number} */ seconds) => Math.round((seconds / 3600) * 10) / 10

/** A ticket carried over counts in every sprint it was in. @param {Ticket[]} tickets @param {string} sprint */
export function summarizeSprint(tickets, sprint) {
  const list = tickets.filter((t) => t.sprints.some((s) => s.name === sprint))
  const sum = (/** @type {Ticket[]} */ items, /** @type {(t: Ticket) => number} */ of) => items.reduce((n, t) => n + of(t), 0)

  /** @param {(t: Ticket) => string[]} namesOf */
  function group(namesOf) {
    /** @type {Map<string, Ticket[]>} */
    const buckets = new Map()
    for (const t of list) {
      const names = namesOf(t)
      for (const name of names.length ? names : ['None']) buckets.set(name, [...(buckets.get(name) ?? []), t])
    }
    return [...buckets]
      .map(([name, items]) => ({ name, count: items.length, points: sum(items, (t) => t.points ?? 0), hours: hours(sum(items, (t) => t.estimate)) }))
      .sort((a, b) => b.points - a.points || b.count - a.count || a.name.localeCompare(b.name))
  }

  return {
    totals: {
      count: list.length,
      points: sum(list, (t) => t.points ?? 0),
      donePoints: sum(list.filter((t) => t.category === 'done'), (t) => t.points ?? 0),
      unpointed: list.filter((t) => t.points === null).length,
      estimate: hours(sum(list, (t) => t.estimate)),
      spent: hours(sum(list, (t) => t.spent)),
      remaining: hours(sum(list, (t) => t.remaining)),
    },
    groups: {
      status: group((t) => [t.status]),
      label: group((t) => t.labels),
      component: group((t) => t.components),
      version: group((t) => t.fixVersions),
    },
  }
}

/** Jira's backlog layout: one section per open sprint (active first), everything else under Backlog. @param {import('./jira.js').Ticket[]} tickets */
export function backlogGroups(tickets) {
  /** @type {Map<string, {name: string, state: string, order: number, points: number, tickets: import('./jira.js').Ticket[]}>} */
  const groups = new Map()
  for (const ticket of tickets) {
    const sprint = ticket.sprints?.find((s) => s.state === 'active') ?? ticket.sprints?.find((s) => s.state === 'future')
    const name = sprint?.name ?? 'Backlog'
    const state = sprint?.state ?? ''
    const group = groups.get(name) ?? { name, state, order: state === 'active' ? 0 : state === 'future' ? 1 : 2, points: 0, tickets: [] }
    group.points += ticket.points ?? 0
    group.tickets.push(ticket)
    groups.set(name, group)
  }
  return [...groups.values()]
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((g) => ({ ...g, tickets: g.tickets.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true })) }))
}
