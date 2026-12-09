// Adapted from the original OpenCity weapon recipes (see LICENSE-NOTES.md).
export const recipes = {
  'scanner-static': [[.09, 2400, .24, true, 0], [.05, 1120, .13, false, 0]],
    'dry-fire':[[.012,2800,.20,true,0,'highpass'],[.027,730,.12,false,.008,'bandpass']],
    safety:[[.008,3100,.10,true,0,'highpass'],[.016,1150,.08,false,.005,'bandpass']],
    rack:[[.090,1350,.27,true,0,'bandpass'],[.030,460,.20,false,.067,'bandpass'],[.017,3400,.19,true,.075,'highpass']],
    'press-check':[[.050,980,.14,true,0,'bandpass'],[.022,630,.09,false,.043,'bandpass']],
    'slide-released':[[.038,2100,.26,true,0,'highpass'],[.046,390,.22,false,.013,'bandpass']],
    'magazine-inserted':[[.050,760,.17,true,0,'bandpass'],[.035,240,.22,false,.022,'lowpass'],[.012,3200,.15,true,.040,'highpass']],
    'magazine-ejected':[[.028,1900,.12,true,0,'bandpass'],[.021,580,.11,false,.008,'bandpass']],
    'magazine-grabbed':[[.033,640,.10,true,0,'lowpass']],
    reload:[[.070,1240,.19,true,0,'bandpass'],[.038,390,.15,false,.12,'lowpass']],
    'impact-hard':[[.045,1430,.32,true,0,'bandpass'],[.038,290,.14,false,0,'lowpass']],
    'impact-soft':[[.055,490,.24,true,0,'lowpass']],
    'melee-body': [[.092, 166, .42, true, 0, 'lowpass'], [.026, 630, .17, true, 0, 'bandpass']],
    'melee-guard': [[.040, 270, .22, true, 0, 'lowpass'], [.021, 1160, .13, true, 0, 'bandpass']],
    'tire-hiss':[[.22,2100,.43,true,0,'bandpass'],[.21,3400,.22,true,.17,'highpass']],
    glass:[[.062,3200,.34,true,0,'highpass'],[.045,1800,.13,false,.018,'bandpass']],
    honk:[[.36,455,.75,false,0,'lowpass'],[.31,337,.46,false,.04,'lowpass']],
    siren:[[.39,970,1.3,false,0,'lowpass'],[.39,1220,1.1,false,.36,'lowpass']],
    explosion:[[.19,460,.8,true,0,'lowpass'],[.32,58,.92,false,0,'lowpass'],[.1,1850,.29,true,0,'bandpass']],
    'casing-tap':[[.013,4200,.09,true,0,'highpass'],[.043,2400,.07,false,.002,'bandpass']],
    'round-ejected':[[.018,1800,.08,true,0,'bandpass']],
    footstep:[[.070,310,.12,true,0,'lowpass'],[.048,85,.12,false,0,'lowpass']],
    'footstep-concrete':[[.067,730,.15,true,0,'lowpass'],[.055,100,.13,false,0,'lowpass']],
    'footstep-metal':[[.035,1700,.12,true,0,'bandpass'],[.090,280,.11,false,.008,'bandpass']],
    'footstep-wood':[[.045,580,.13,true,0,'lowpass'],[.075,145,.14,false,.004,'bandpass']],
};

recipes.shot = [[.029,4800,.95,true,0,'highpass'],[.145,680,.48,true,.012,'lowpass'],[.115,125,.72,false,0,'lowpass']];
recipes.rifle = [[.029,3850,.95,true,0,'highpass'],[.145,510,.48,true,.012,'lowpass'],[.115,92,.72,false,0,'lowpass']];
// W2 arsenal: a suppressor leaves a muffled thump and the action's clack; a shotgun is a wider, lower boom.
recipes['shot-suppressed'] = [[.02,1900,.32,true,0,'bandpass'],[.06,420,.28,true,.004,'lowpass'],[.012,3600,.14,true,.018,'highpass']];
recipes['rifle-suppressed'] = [[.024,1500,.38,true,0,'bandpass'],[.08,330,.33,true,.004,'lowpass'],[.014,3100,.16,true,.022,'highpass']];
recipes.shotgun = [[.034,3100,.95,true,0,'highpass'],[.21,380,.6,true,.01,'lowpass'],[.16,70,.82,false,0,'lowpass']];
recipes['grenade-bounce'] = [[.03,1250,.22,true,0,'bandpass'],[.02,2600,.12,false,.004,'bandpass']];
recipes.latch = [[.09,190,.65,true,0,'lowpass'],[.022,2100,.4,true,0,'highpass']];
recipes.ricochet = [[.18,3200,.42,false,0,'bandpass']];
// Street furniture (goal B8): a lamp post's base cracking, and a hydrant's cap shearing off under pressure.
recipes['prop-snap'] = [[.05,2400,.5,true,0,'highpass'],[.14,150,.62,false,0,'lowpass'],[.07,640,.3,true,.03,'bandpass']];
recipes['prop-pop'] = [[.16,330,.6,true,0,'lowpass'],[.07,1500,.38,true,0,'bandpass'],[.11,120,.5,false,0,'lowpass']];
recipes.scream = [[.45,660,.6,false,0,'bandpass'],[.31,1330,.23,false,.024,'bandpass']];
