function recordBid(auction, id, points) {
  auction.calls.push({ id, points })
  if (points) {
    auction.points = points
    auction.landlordId = id
  }
  if (points !== 3 && auction.calls.length < auction.order.length) return false
  auction.landlordId ||= auction.order[0]
  auction.points ||= 1
  return true
}

module.exports = { recordBid }
