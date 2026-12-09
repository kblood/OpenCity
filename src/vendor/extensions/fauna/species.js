// Fauna species: behaviour data for real-world animals (pure data, no engine). Distances in metres, speeds in m/s,
// times in seconds. Body proportions and gaits come from the renderer (creature-kit real species); these numbers are how
// an animal of that species reacts to people, vehicles and noise.
//
// class   pet (tameable: trust, pet, feed), urban (city wildlife, fear only), farm (fear only, kept in pens), wild
// comfort [far, near]: comfort radius at zero trust and at full trust (it shrinks as trust grows)
// awareness: how far the animal notices a person at all; fleeDistance: how far it runs before it stops to check
// speeds: walk and run targets (a host passes the built clip speeds to spawn() for skate-free playback)
// wags: shows friendliness by wagging (a dog); otherwise a raised tail (a cat's tail-up greeting)
// warn / calm / greet / hurt: vocal cue names the host maps to sounds
// rest: weights of the resting poses an idle animal picks between (idle, sit, lie)
// boldness, curiosity: [min, max] of the per-individual traits
//
// Sources for the flight distances (alert and flight initiation distances of urban and rural animals): Blumstein 2006
// (Animal Behaviour 71: 389-399), Møller 2008 (urban birds), Stankowich 2008 (ungulates, review), and for domestic
// cats and dogs the approach guidance in feline / canine behaviour handbooks (Bradshaw 2012, Horwitz & Mills 2009).

export const FAUNA_CLASSES = Object.freeze(['pet', 'urban', 'farm', 'wild']);

const freezeDeep = o => { for (const v of Object.values(o)) if (v && typeof v === 'object') freezeDeep(v); return Object.freeze(o); };

export const FAUNA_SPECIES = freezeDeep({
  cat: {
    class: 'pet', tameable: true, follows: false, remembers: true, flies: false, wags: false,
    comfort: [3, 0.6], awareness: 16, fleeDistance: 12, speeds: { walk: 0.37, run: 3.2 }, turnRate: 5,
    reach: 0.9, warn: 'hiss', calm: 'purr', greet: 'meow', hurt: 'yowl', rest: { idle: 3, sit: 3, lie: 2 },
    boldness: [0.15, 0.7], curiosity: [0.3, 0.95], carRadius: 7, wanderRadius: 10,
  },
  dog: {
    class: 'pet', tameable: true, follows: true, remembers: true, flies: false, wags: true,
    comfort: [3.5, 0.8], awareness: 22, fleeDistance: 16, speeds: { walk: 0.47, run: 4 }, turnRate: 4,
    reach: 1.1, warn: 'bark', calm: 'pant', greet: 'whine', hurt: 'yelp', rest: { idle: 4, sit: 3, lie: 2 },
    boldness: [0.35, 0.9], curiosity: [0.45, 1], carRadius: 8, wanderRadius: 14,
  },
  pigeon: {
    class: 'urban', tameable: false, follows: false, remembers: false, flies: true, flock: true,
    comfort: [2.5, 2.5], awareness: 10, fleeDistance: 22, speeds: { walk: 0.35, run: 1.2, fly: 7 }, turnRate: 7,
    reach: 0, warn: 'flap', calm: 'coo', greet: 'coo', hurt: 'flap', rest: { idle: 5, sit: 1, lie: 0 },
    boldness: [0.3, 0.8], curiosity: [0.2, 0.6], carRadius: 5, wanderRadius: 6,
  },
  sparrow: {
    class: 'urban', tameable: false, follows: false, remembers: false, flies: true, flock: true,
    comfort: [3.5, 3.5], awareness: 10, fleeDistance: 15, speeds: { walk: 0.25, run: 0.8, fly: 8 }, turnRate: 9,
    reach: 0, warn: 'chirp', calm: 'chirp', greet: 'chirp', hurt: 'chirp', rest: { idle: 5, sit: 1, lie: 0 },
    boldness: [0.2, 0.6], curiosity: [0.2, 0.5], carRadius: 5, wanderRadius: 5,
  },
  rat: {
    class: 'urban', tameable: false, follows: false, remembers: false, flies: false,
    comfort: [4, 4], awareness: 10, fleeDistance: 9, speeds: { walk: 0.3, run: 2.6 }, turnRate: 8,
    reach: 0, warn: 'squeak', calm: 'squeak', greet: 'squeak', hurt: 'squeak', rest: { idle: 4, sit: 1, lie: 0 },
    boldness: [0.1, 0.5], curiosity: [0.2, 0.6], carRadius: 5, wanderRadius: 6,
  },
  squirrel: {
    class: 'urban', tameable: false, follows: false, remembers: false, flies: false,
    comfort: [5, 5], awareness: 14, fleeDistance: 10, speeds: { walk: 0.4, run: 4.5 }, turnRate: 9,
    reach: 0, warn: 'chatter', calm: 'chatter', greet: 'chatter', hurt: 'squeak', rest: { idle: 4, sit: 2, lie: 0 },
    boldness: [0.2, 0.6], curiosity: [0.3, 0.7], carRadius: 6, wanderRadius: 8,
  },
  cow: {
    class: 'farm', tameable: false, follows: false, remembers: false, flies: false,
    comfort: [4, 4], awareness: 20, fleeDistance: 10, speeds: { walk: 1, run: 4 }, turnRate: 2,
    reach: 0, warn: 'moo', calm: 'moo', greet: 'moo', hurt: 'bellow', rest: { idle: 4, sit: 0, lie: 2 },
    boldness: [0.4, 0.8], curiosity: [0.3, 0.7], carRadius: 8, wanderRadius: 20,
  },
  sheep: {
    class: 'farm', tameable: false, follows: false, remembers: false, flies: false, flock: true,
    comfort: [6, 6], awareness: 22, fleeDistance: 12, speeds: { walk: 0.8, run: 3.5 }, turnRate: 3,
    reach: 0, warn: 'bleat', calm: 'bleat', greet: 'bleat', hurt: 'bleat', rest: { idle: 4, sit: 0, lie: 2 },
    boldness: [0.1, 0.5], curiosity: [0.2, 0.5], carRadius: 8, wanderRadius: 15,
  },
  pig: {
    class: 'farm', tameable: false, follows: false, remembers: false, flies: false,
    comfort: [3, 3], awareness: 14, fleeDistance: 8, speeds: { walk: 0.7, run: 3 }, turnRate: 3,
    reach: 0, warn: 'grunt', calm: 'grunt', greet: 'grunt', hurt: 'squeal', rest: { idle: 3, sit: 0, lie: 3 },
    boldness: [0.3, 0.7], curiosity: [0.4, 0.8], carRadius: 7, wanderRadius: 12,
  },
  chicken: {
    class: 'farm', tameable: false, follows: false, remembers: false, flies: false, flock: true,
    comfort: [2.5, 2.5], awareness: 10, fleeDistance: 7, speeds: { walk: 0.5, run: 2.5 }, turnRate: 8,
    reach: 0, warn: 'cluck', calm: 'cluck', greet: 'cluck', hurt: 'squawk', rest: { idle: 5, sit: 1, lie: 0 },
    boldness: [0.2, 0.6], curiosity: [0.3, 0.7], carRadius: 5, wanderRadius: 8,
  },
  deer: {
    class: 'wild', tameable: false, follows: false, remembers: false, flies: false,
    comfort: [30, 30], awareness: 60, fleeDistance: 60, speeds: { walk: 1.1, run: 9 }, turnRate: 4,
    reach: 0, warn: 'snort', calm: 'snort', greet: 'snort', hurt: 'bleat', rest: { idle: 4, sit: 0, lie: 2 },
    boldness: [0.05, 0.35], curiosity: [0.2, 0.5], carRadius: 25, wanderRadius: 40,
  },
  fox: {
    class: 'wild', tameable: false, follows: false, remembers: false, flies: false,
    comfort: [12, 12], awareness: 35, fleeDistance: 30, speeds: { walk: 0.7, run: 7 }, turnRate: 6,
    reach: 0, warn: 'bark', calm: 'yip', greet: 'yip', hurt: 'scream', rest: { idle: 3, sit: 2, lie: 2 },
    boldness: [0.2, 0.6], curiosity: [0.3, 0.7], carRadius: 12, wanderRadius: 30,
  },
  rabbit: {
    class: 'wild', tameable: false, follows: false, remembers: false, flies: false,
    comfort: [8, 8], awareness: 25, fleeDistance: 15, speeds: { walk: 0.3, run: 7 }, turnRate: 10,
    reach: 0, warn: 'thump', calm: 'none', greet: 'none', hurt: 'squeal', rest: { idle: 4, sit: 3, lie: 0 },
    boldness: [0.05, 0.4], curiosity: [0.1, 0.4], carRadius: 10, wanderRadius: 10,
  },
});
export const FAUNA_SPECIES_IDS = Object.freeze(Object.keys(FAUNA_SPECIES));

/** Live animals per class, per quality tier (the simulation cost is tiny; the cap is for the renderer). */
export const FAUNA_BUDGETS = freezeDeep({
  minimal: { pet: 2, urban: 4, farm: 6, wild: 1, simRadius: 40, cullRadius: 90 },
  low: { pet: 4, urban: 8, farm: 10, wild: 2, simRadius: 50, cullRadius: 120 },
  mid: { pet: 8, urban: 14, farm: 16, wild: 4, simRadius: 60, cullRadius: 150 },
  high: { pet: 14, urban: 24, farm: 24, wild: 6, simRadius: 80, cullRadius: 200 },
});

/** Which species live in which kind of zone (a host may pass its own table to planPopulation). */
export const ZONE_FAUNA = freezeDeep({
  yard: [['cat', 3]],
  sidewalk: [['pigeon', 3], ['cat', 1], ['dog', 1]],
  plaza: [['pigeon', 4], ['sparrow', 2]],
  park: [['squirrel', 3], ['pigeon', 2], ['dog', 2], ['sparrow', 2], ['cat', 1]],
  alley: [['rat', 3], ['cat', 2]],
  pen: [],
  field: [['rabbit', 3], ['fox', 1], ['deer', 1]],
  woods: [['deer', 2], ['fox', 2], ['rabbit', 2], ['squirrel', 2]],
});

/** Body-language cues, mildest first: what the renderer shows and the HUD may name. */
export const FAUNA_CUES = Object.freeze(['relaxed', 'friendly', 'curious', 'alert', 'wary', 'afraid']);
