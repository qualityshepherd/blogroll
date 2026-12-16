// Who can mention you: your roll (hop 0), plus the rolls of friends who are
// on blogroll themselves (hop 1). Never hop 2. rolls maps domain -> roll,
// and only blogs with a <link rel="blogroll"> are in it.
export const circleFor = (domain, rolls) => {
  const mine = rolls.get(domain)
  if (!mine) return []

  const circle = new Map()
  for (const { domain: pick, url } of mine) {
    if (pick !== domain && !circle.has(pick)) circle.set(pick, { domain: pick, url, hop: 0, via: [] })
  }

  for (const friend of [...circle.values()]) {
    for (const { domain: theirs, url } of rolls.get(friend.domain) || []) {
      if (theirs === domain) continue
      const known = circle.get(theirs)
      if (!known) circle.set(theirs, { domain: theirs, url, hop: 1, via: [friend.domain] })
      else if (known.hop === 1) known.via.push(friend.domain)
    }
  }

  return [...circle.values()]
}
