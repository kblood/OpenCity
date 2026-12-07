// GameSystems business extension: prices. A shelf price is base * type markup * district factor * time surcharge, rounded to a
// whole dollar (fuel keeps cents). The host owns the district table (OpenCity feeds its economy's), these are the defaults.
export const DEFAULT_DISTRICT_PRICE = Object.freeze({ downtown: 1.12, suburbs: 1, docks: 0.95, industrial: 0.9, park: 1.06, highway: 1.22 });

/** Price factor for a district id (1 when unknown). */
export function districtFactor(table, district) {
  const value = table?.[district];
  return Number.isFinite(value) && value > 0 ? value : 1;
}

// Late-night convenience: shops that stay open all night charge a little more between 22:00 and 05:00.
export function nightSurcharge(def, hour) {
  if (!def.nightSurcharge) return 1;
  const h = ((hour % 24) + 24) % 24;
  return h >= 22 || h < 5 ? def.nightSurcharge : 1;
}

export function priceOf(item, def, { district = 1, hour = 12, markup = 1 } = {}) {
  const raw = item.price * (def.markup ?? 1) * markup * district * nightSurcharge(def, hour);
  return item.unit === 'L' ? Math.round(raw * 100) / 100 : Math.max(1, Math.round(raw));
}
