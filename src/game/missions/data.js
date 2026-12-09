export const missions = [
  {
    id: 'glass-invoice', name: 'Glass Invoice', contact: 'Iona Vale', payout: 680,
    start: [0, -1], model: 'vireo_coupe', vehicle: [1, -2], locked: true,
    objectives: [
      { type: 'go', at: [1, -2], text: 'Reach the street where the Vireo is parked.', dialogue: 'Iona: The blue coupe belongs to a man who invoices twice.' },
      { type: 'eliminate', at: [1, -2], actor: 'guard', text: 'Take down the guard watching the Vireo.' },
      { type: 'enter', target: 'vehicle', text: 'Break into the blue Vireo.' },
      { type: 'go', at: [-2, 1], text: 'Take the coupe through the west intersection.', inVehicle: true, minHealth: 0.65 },
      { type: 'deliver', at: [-2, 2], target: 'vehicle', minHealth: 0.65, text: 'Stop the coupe at Iona’s collection point.', dialogue: 'Iona: Every new dent comes out of the invoice.' },
    ],
  },
  {
    id: 'last-address', name: 'Last Known Address', contact: 'Neri Moss', payout: 840,
    start: [-1, 0], model: 'halden_suv', vehicle: [-1, 0],
    objectives: [
      { type: 'go', at: [-1, 0], text: 'Meet Neri at the pickup.', dialogue: 'Neri: Meet me by the Halden. Someone sold my address.' },
      { type: 'follow', limit: 90, at: [-1, 0], actor: 'contact', target: 'actor', radius: 11, text: 'Follow Neri to the pickup corner.' },
      { type: 'enter', target: 'vehicle', text: 'Get behind the wheel of the Halden.' },
      { type: 'survive', at: [2, 1], seconds: 25, heat: true, text: 'Stay alive while the police close in.', dialogue: 'Neri: That siren is looking for us. Start driving.' },
      { type: 'escape', target: 'rival', rival: true, heatOnRetry: true, at: [2, -2], radius: 52, limit: 150, text: 'Put distance between you and the rival car.' },
      { type: 'loseWanted', heatOnRetry: true, at: [2, -2], text: 'Lose the police. Try the northeast streets.' },
      { type: 'deliver', at: [2, 1], target: 'vehicle', text: 'Stop at Neri’s rendezvous.' },
    ],
  },
  {
    id: 'night-manifest', name: 'Night Manifest', contact: 'Mara Silt', payout: 1050,
    start: [1, 0], model: 'tolvan_box', vehicle: [2, 1], locked: true,
    objectives: [
      { type: 'go', at: [2, 1], text: 'Find the Tolvan box truck.', dialogue: 'Mara: I need the whole truck. Don’t open the cargo doors.' },
      { type: 'enter', target: 'vehicle', text: 'Take the Tolvan.' },
      { type: 'go', at: [-2, -2], inVehicle: true, limit: 150, text: 'Drive the Tolvan to the north transfer street.' },
      { type: 'deliver', at: [-2, 2], target: 'vehicle', limit: 90, text: 'Stop the truck at the drop-off before time runs out.' },
    ],
  },
  {
    id: 'corner-courier', name: 'Corner Courier', contact: 'Pax Reed', payout: 115, repeat: true,
    start: [0, 0],
    objectives: [
      { type: 'go', at: [0, 0], text: 'Pick up the envelope.', dialogue: 'Pax: Three blocks. I’ll pay more each time you make it.' },
      { type: 'go', at: [1, -2], limit: 160, text: 'Take the envelope to the courier drop.' },
    ],
  },
];
