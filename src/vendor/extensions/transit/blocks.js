// Fixed-block signalling for one track (one leg of a rail line). The track is cut into blocks; a block is occupied by any
// vehicle tail or closure inside it; a vehicle may not enter an occupied block, so its movement authority ends at that
// block's start. Aspects (green / yellow / red) are derived from the occupancy for the signal lamps.
//
//   const blocks = createBlocks({ length: 900, blockLength: 120 });
//   blocks.limit(occupants, selfS, { half: 15, gap: 6 }) -> centre-s the vehicle may reach
//   blocks.aspects(occupants) -> [{ s, aspect: 'green'|'yellow'|'red' }]
export function createBlocks({ length, blockLength = 120 }) {
  const count = Math.max(1, Math.ceil(length / blockLength));
  const block = (s) => Math.min(count - 1, Math.max(0, Math.floor(s / blockLength)));
  return {
    count, blockLength, length,
    block,
    start: (index) => index * blockLength,
    /**
     * Furthest centre position a vehicle at `selfS` (half-length `half`) may move to. `occupants` are { tail } positions of
     * everything ahead that blocks the track (other vehicles' tails, closures).
     */
    limit(occupants, selfS, { half = 12, gap = 6 } = {}) {
      let limit = Infinity;
      const ownBlock = block(selfS + half);
      for (const o of occupants) {
        if (o.tail < selfS - half) continue;
        const target = block(o.tail);
        // a vehicle may not enter an occupied block: its head stops at that block's start (or behind the tail if already in it)
        const headLimit = target <= ownBlock ? o.tail - gap : target * blockLength - gap;
        limit = Math.min(limit, headLimit - half);
      }
      return limit;
    },
    aspects(occupants) {
      const occupied = new Uint8Array(count);
      for (const o of occupants) occupied[block(o.tail)] = 1;
      const out = [];
      for (let i = 0; i < count; i++) {
        const aspect = occupied[i] ? 'red' : occupied[i + 1] ? 'yellow' : 'green';
        out.push({ s: i * blockLength, block: i, aspect });
      }
      return out;
    },
  };
}
