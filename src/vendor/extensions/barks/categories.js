// GameSystems barks extension: bark categories. Pure data.
//   priority          higher preempts lower when the concurrency limit is full
//   cooldown          s between two barks of this category anywhere (city-wide)
//   speakerCooldown   s before the same speaker barks this category again
//   range             m beyond which a bark is not started (the player's own lines ignore range)
//   fallback          category to try when a voice has no lines for this one
//   caption           short descriptive caption when a line has no text (accessibility)
export const BARK_CATEGORIES = Object.freeze({
  police_orders:       { priority: 6, cooldown: 2.5, speakerCooldown: 5, range: 45, caption: 'Police! Stop right there!' },
  pain:                { priority: 5, cooldown: 0.4, speakerCooldown: 1.5, range: 30, caption: '(cries out in pain)' },
  gunfire_panic:       { priority: 5, cooldown: 0.8, speakerCooldown: 6, range: 45, caption: '(screams)' },
  carjacked:           { priority: 5, cooldown: 2, speakerCooldown: 6, range: 30, caption: 'Hey! That\'s my car!' },
  call_police:         { priority: 4, cooldown: 3, speakerCooldown: 10, range: 30, caption: 'I\'m calling the police!' },
  witness_crime:       { priority: 4, cooldown: 2, speakerCooldown: 8, range: 30, caption: 'Did you see that?' },
  flee:                { priority: 4, cooldown: 1, speakerCooldown: 6, range: 30, caption: 'Get away from me!' },
  threaten:            { priority: 4, cooldown: 1.5, speakerCooldown: 4, range: 25, fallback: 'insult_reply', caption: 'You want trouble?' },
  trouble:             { priority: 3, cooldown: 20, speakerCooldown: 30, range: 20, fallback: 'threaten', caption: 'What are you looking at?' },
  insult_reply:        { priority: 3, cooldown: 1, speakerCooldown: 3, range: 25, caption: 'Watch your mouth.' },
  bumped:              { priority: 3, cooldown: 1.5, speakerCooldown: 5, range: 15, caption: 'Hey, watch it!' },
  near_miss:           { priority: 3, cooldown: 1.5, speakerCooldown: 6, range: 30, caption: 'Whoa! Slow down!' },
  mind_your_business:  { priority: 3, cooldown: 2, speakerCooldown: 6, range: 20, caption: 'Do you mind? This is private.' },
  following_suspicion: { priority: 3, cooldown: 3, speakerCooldown: 8, range: 25, caption: 'Why are you following me?' },
  comment_armed:       { priority: 3, cooldown: 6, speakerCooldown: 20, range: 18, fallback: 'witness_crime', caption: 'Is that a gun?' },
  taxi_passenger:      { priority: 3, cooldown: 4, speakerCooldown: 8, range: 15, caption: '(the passenger talks)' },
  insult:              { priority: 3, cooldown: 0.6, speakerCooldown: 1.2, range: 30, fallback: 'insult_reply', caption: 'Get lost.' },
  greeting:            { priority: 2, cooldown: 0.8, speakerCooldown: 4, range: 20, caption: 'Hello.' },
  compliment:          { priority: 2, cooldown: 0.8, speakerCooldown: 4, range: 20, caption: 'Thanks, that\'s kind.' },
  comment_player:      { priority: 2, cooldown: 8, speakerCooldown: 25, range: 15, fallback: 'greeting', caption: 'Hey there.' },
  comment_car:         { priority: 2, cooldown: 10, speakerCooldown: 25, range: 15, fallback: 'greeting', caption: 'Nice car.' },
  beg:                 { priority: 2, cooldown: 15, speakerCooldown: 30, range: 12, fallback: 'greeting', caption: 'Spare some change?' },
  weather_rain:        { priority: 1, cooldown: 15, speakerCooldown: 40, range: 15, fallback: 'smalltalk', caption: 'Some weather, huh?' },
  animal_aww:          { priority: 1, cooldown: 10, speakerCooldown: 30, range: 15, caption: 'Aww, look at that.' },
  smalltalk:           { priority: 1, cooldown: 0, speakerCooldown: 0, range: 14, caption: '(chatting)' },
});

/** The category chain to try for a request: the category, then its fallbacks (no cycles). */
export function categoryChain(categories, category) {
  const chain = [];
  for (let c = category; c && !chain.includes(c); c = categories[c]?.fallback) chain.push(c);
  return chain;
}
