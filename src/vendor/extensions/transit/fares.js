// Flat fares with a transfer window. Engine-free: the game decides how the amount is paid.
//
//   const fares = createFares({ flat: 2.5, perMode: { metro: 3 }, transferWindow: 2400 });
//   const ticket = fares.charge(null, { lineId: 'B1', mode: 'bus' }, now);   // { amount: 2.5, transfer: false, ... }
//   fares.charge(ticket, { lineId: 'M1', mode: 'metro' }, now + 300);         // { amount: 0, transfer: true }
export function createFares({ flat = 2.5, perMode = {}, perLine = {}, transferWindow = 2400, freeTransfers = true } = {}) {
  const price = (line) => perLine[line.lineId ?? line.id] ?? line.fare ?? perMode[line.mode] ?? flat;
  return {
    price,
    /** `ticket` is the previous ticket of this rider (or null). Returns the new ticket; `.amount` is what to pay now. */
    charge(ticket, line, now) {
      const id = line.lineId ?? line.id;
      const transfer = Boolean(freeTransfers && ticket && now - ticket.paidAt <= transferWindow && ticket.lineId !== id && ticket.amountPaid > 0);
      const amount = transfer ? 0 : price(line);
      return { lineId: id, mode: line.mode, paidAt: transfer ? ticket.paidAt : now, amount, amountPaid: transfer ? ticket.amountPaid : amount, transfer };
    },
  };
}
