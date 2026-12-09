const MODE = 'doubleTeams'
const { initialSeed, shuffle } = require('./state')

function doubleTeamAssignments(count, seed) {
  const roles = ['red', 'blue'].flatMap(team => Array.from({ length: count / 2 }, (_, index) =>
    ({ team, role: index === 0 ? 'captain' : 'deputy' })))
  return shuffle({ seed: initialSeed(seed) }, roles)
}

function validDoubleTeams(participants) {
  return ['red', 'blue'].every(team => {
    const members = participants.filter(entry => entry.team === team)
    return members.length === participants.length / 2 &&
      members.filter(entry => entry.role === 'captain').length === 1 &&
      members.every(entry => entry.role === 'captain' || entry.role === 'deputy')
  })
}

function doubleTeamRelations(state, actor, living) {
  const relations = new Map([[actor.id, 1]])
  const known = living.filter(p => p.id !== actor.id && p.life > 1)
  const uncovered = state.players.filter(p => p.id === actor.id || p.life > 1)
  const unknown = state.players.length - uncovered.length
  const allies = state.players.length / 2 - uncovered.filter(p => p.team === actor.team).length
  const prior = unknown ? 2 * allies / unknown - 1 : 0
  for (const peer of known) relations.set(peer.id, peer.team === actor.team ? 1 : -1)
  const evidence = new Map()
  if (allies > 0 && allies < unknown && known.length) {
    for (const entry of state.log) {
      if (entry.only && entry.only !== actor.id) continue
      const target = relations.get(entry.targetId)
      if (!target || !entry.actorId || relations.has(entry.actorId)) continue
      const weight = entry.type === 'damage' ? -.2 * Math.min(2, entry.amount || 0) : entry.type === 'heal' ? .33 : 0
      if (weight) evidence.set(entry.actorId, (evidence.get(entry.actorId) || 0) + weight * target)
    }
  }
  for (const peer of living) {
    if (relations.has(peer.id)) continue
    const estimate = Math.min(.88, Math.max(-.88, prior + (evidence.get(peer.id) || 0)))
    // When the table is still dark, favor proactive use over waiting for someone else to reveal a side.
    relations.set(peer.id, allies === unknown ? 1 : !allies ? -1 : Math.min(-.12, estimate) + Math.max(0, estimate - .18))
  }
  return relations
}

module.exports = { MODE, doubleTeamAssignments, validDoubleTeams, doubleTeamRelations }
