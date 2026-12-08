// GameSystems business extension: what staff and customers say. Original lines, grouped by situation and by the type's `lines`
// style. BUSINESS_BARK_CATEGORIES merges into the barks scheduler's categories; each falls back to a stock category, so a voice
// pack without shop lines still speaks (its greeting, its flee line) while the caption shows the shop text.
export const BUSINESS_BARK_CATEGORIES = Object.freeze({
  shop_greeting: { priority: 2, cooldown: 1.5, speakerCooldown: 6, range: 12, fallback: 'greeting', caption: 'Welcome in.' },
  shop_thanks: { priority: 2, cooldown: 1, speakerCooldown: 3, range: 12, fallback: 'compliment', caption: 'Thanks, have a good one.' },
  shop_closed: { priority: 2, cooldown: 2, speakerCooldown: 8, range: 10, fallback: 'mind_your_business', caption: 'We are closed.' },
  shop_broke: { priority: 2, cooldown: 2, speakerCooldown: 6, range: 10, fallback: 'mind_your_business', caption: 'That is not enough.' },
  shop_hands_up: { priority: 5, cooldown: 1, speakerCooldown: 4, range: 18, fallback: 'flee', caption: 'Take it, just take it!' },
  shop_alarm: { priority: 5, cooldown: 3, speakerCooldown: 10, range: 30, fallback: 'call_police', caption: 'Silent alarm! Police!' },
  shop_gunfire: { priority: 5, cooldown: 2, speakerCooldown: 6, range: 25, fallback: 'gunfire_panic', caption: 'Get down!' },
});

export const LINES = Object.freeze({
  retail: {
    shop_greeting: ['Hi there. What can I get you?', 'Evening. Anything I can help with?', 'Morning. Take your time.', 'Hello. Looking for something?'],
    shop_thanks: ['Thanks. Mind how you go.', 'All yours. Come again.', 'There you go. Have a good one.'],
    shop_closed: ['We are shut. Come back when we open.', 'Doors are locked until opening time.', 'Not serving right now.'],
    shop_broke: ['That is a bit short.', 'You need a little more than that.', 'Card machine is down. Cash only, and not enough.'],
  },
  food: {
    shop_greeting: ['What can I get started for you?', 'Hungry? Menu is up on the board.', 'Hi, ready to order?', 'Welcome in. What will it be?'],
    shop_thanks: ['Enjoy your meal.', 'Hot and fresh. Enjoy.', 'There you go. Mind it, it is hot.'],
    shop_closed: ['Kitchen is closed. We open again soon.', 'Sorry, not serving.'],
    shop_broke: ['That does not cover it.', 'You are short on that order.'],
    drive_thru: ['Welcome. Pull up and tell me your order.', 'Drive-thru is open. What can I get you?'],
    drive_thru_ready: ['First window, please.', 'That is ready at the window.', 'Pull forward to the window.'],
  },
  bank: {
    shop_greeting: ['Good day. How can we help?', 'Welcome. Teller is free.', 'Hello. Deposit or withdrawal?'],
    shop_thanks: ['All settled. Thank you.', 'Your balance is updated. Good day.'],
    shop_closed: ['The branch is closed. The ATM is outside.', 'Counters reopen in the morning.'],
    shop_broke: ['The account does not hold that much.', 'That is over what you have on deposit.'],
  },
  robbery: {
    shop_hands_up: ['Okay, okay! Take the money!', 'Please, do not shoot! It is all in the till!', 'Easy! Whatever you want!', 'Do not hurt me, it is yours!'],
    shop_alarm: ['Silent alarm is on. They are coming.', 'The police are on the way!', 'I pressed the button, run!'],
    shop_gunfire: ['Down! Everyone get down!', 'Shots! Get out of here!', 'Call the police!'],
  },
  customer: {
    shop_greeting: ['Hi.', 'Busy tonight, huh?', 'Excuse me.', 'Is this the queue?'],
    shop_gunfire: ['Gun! Run!', 'She has a gun!', 'Get out! Get out!', 'Oh no, oh no!'],
  },
});

/** A random line for a situation in a style ('retail' | 'food' | 'bank' | 'robbery' | 'customer'). */
export function pickLine(style, situation, random = Math.random) {
  const list = LINES[style]?.[situation] ?? LINES.retail[situation];
  if (!list?.length) return BUSINESS_BARK_CATEGORIES[situation]?.caption ?? '';
  return list[Math.floor(random() * list.length) % list.length];
}
