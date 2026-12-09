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
  // Talks the player starts (social/dialogue.js). Player-driven, so no city-wide cooldown; the fallbacks let a small pack
  // answer every one of them from a few general lines.
  talk_open:              { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'greeting', caption: 'Yes? What is it?' },
  talk_open_warm:         { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_open', caption: 'Hi! What can I do for you?' },
  talk_open_wary:         { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_open', caption: 'Uh, can I help you?' },
  talk_open_night:        { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_open', caption: 'Bit late to be chatting, isn\'t it?' },
  talk_open_armed:        { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'comment_armed', caption: 'Easy with that thing. What do you want?' },
  talk_open_wanted:       { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_open_wary', caption: 'Hey, wait. Aren\'t you the one they\'re looking for?' },
  talk_open_witnessed:    { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_open_wary', caption: 'I saw what you did back there.' },
  talk_refuse:            { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'mind_your_business', caption: 'Not now. Leave me alone.' },
  talk_directions:        { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, caption: 'It\'s that way, a couple of blocks.' },
  talk_no_info:           { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_refuse', caption: 'No idea, sorry.' },
  talk_rumour:            { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_no_info', caption: 'I heard something, but you didn\'t hear it from me.' },
  talk_chat:              { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, caption: 'Oh, you know. Same as always.' },
  talk_chat_night:        { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_chat', caption: 'The city never really sleeps.' },
  talk_chat_rain:         { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'weather_rain', caption: 'This rain, huh?' },
  talk_flirt_yes:         { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'compliment', caption: '(laughs) Smooth. I like that.' },
  talk_flirt_maybe:       { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'compliment', caption: 'Ha. Maybe. Keep trying.' },
  talk_flirt_no:          { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'mind_your_business', caption: 'Not interested.' },
  talk_threat_comply:     { priority: 4, cooldown: 0, speakerCooldown: 0, range: 25, fallback: 'flee', caption: 'Okay, okay! Whatever you want!' },
  talk_threat_defy:       { priority: 4, cooldown: 0, speakerCooldown: 0, range: 25, fallback: 'threaten', caption: 'You picked the wrong person.' },
  talk_help_yes:          { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, caption: 'Here, take this. Good luck.' },
  talk_help_no:           { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_refuse', caption: 'Sorry, I can\'t help you.' },
  talk_help_hide:         { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_help_yes', caption: 'I didn\'t see you. Go.' },
  talk_help_hurt:         { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_directions', caption: 'You\'re bleeding. Get that looked at.' },
  talk_bye_warm:          { priority: 2, cooldown: 0, speakerCooldown: 0, range: 20, caption: 'Take care now.' },
  talk_bye_curt:          { priority: 2, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_bye_warm', caption: 'Right. Bye.' },
  talk_clerk_open:        { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_open', caption: 'Welcome in. Looking for anything?' },
  talk_clerk_chat:        { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_chat', caption: 'Long shift. They always are.' },
  talk_passenger_open:    { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_open', caption: 'Hm? Oh, hi.' },
  talk_passenger_chat:    { priority: 3, cooldown: 0, speakerCooldown: 0, range: 20, fallback: 'talk_chat', caption: 'This line is always late.' },
  talk_police_open:       { priority: 3, cooldown: 0, speakerCooldown: 0, range: 25, fallback: 'talk_open', caption: 'Something I can help you with?' },
  talk_police_armed:      { priority: 4, cooldown: 0, speakerCooldown: 0, range: 25, fallback: 'police_orders', caption: 'Keep that weapon down and talk slowly.' },
  talk_police_wanted:     { priority: 5, cooldown: 0, speakerCooldown: 0, range: 30, fallback: 'police_orders', caption: 'You\'re under arrest. Hands up!' },
  talk_police_warn:       { priority: 5, cooldown: 0, speakerCooldown: 0, range: 30, fallback: 'police_orders', caption: 'Threatening an officer? Bad idea.' },
  talk_police_rumour:     { priority: 3, cooldown: 0, speakerCooldown: 0, range: 25, fallback: 'talk_no_info', caption: 'Keep your nose clean and you won\'t need rumours.' },
  talk_police_directions: { priority: 3, cooldown: 0, speakerCooldown: 0, range: 25, fallback: 'talk_directions', caption: 'Head that way. You can\'t miss it.' },
  talk_police_help:       { priority: 3, cooldown: 0, speakerCooldown: 0, range: 25, fallback: 'talk_police_directions', caption: 'Go to the station and file a report.' },
  talk_police_chat:       { priority: 3, cooldown: 0, speakerCooldown: 0, range: 25, fallback: 'talk_police_open', caption: 'Quiet shift so far. Let\'s keep it that way.' },
});

/** The category chain to try for a request: the category, then its fallbacks (no cycles). */
export function categoryChain(categories, category) {
  const chain = [];
  for (let c = category; c && !chain.includes(c); c = categories[c]?.fallback) chain.push(c);
  return chain;
}
