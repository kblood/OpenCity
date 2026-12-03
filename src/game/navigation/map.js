const markerIcons = {
  'race-start': ['⚑', '#a8e8ff'],
  'race-gate': ['◇', '#72d9fc'],
  'taxi-stop': ['T', '#ffd383'],
  'taxi-drop': ['T', '#96e9c2'],
  'emergency-ambulance': ['+', '#7be6d6'],
  'emergency-fire': ['F', '#ff9281'],
  'emergency-patient': ['+', '#d2fbf2'],
  'emergency-hospital': ['H', '#7be6d6'],
  jump: ['↗', '#ffbc87'],
  'jump-done': ['↗', '#9de3bc'],
  'atlas-tab': ['◆', '#c8afff'],
  store: ['M', '#f1d393'],
  armory: ['A', '#f8ae86'],
  atm: ['$', '#9de3bc'],
  respray: ['R', '#e1c59a'],
  'home-garage': ['G', '#80cde2'],
};

export function createMapView(city, navigation, settings) {
  const size = 768, edge = city.cityEdge;
  const base = document.createElement('canvas');
  base.width = base.height = size;
  const context = base.getContext('2d');
  const scale = size / (2 * edge);
  context.setTransform(scale, 0, 0, scale, size / 2, size / 2);
  context.fillStyle = '#172328';
  context.fillRect(-edge, -edge, 2 * edge, 2 * edge);
  for (const block of city.blocks) {
    const half = (city.grid.pitch - city.grid.roadWidth) / 2;
    context.fillStyle = block.plaza ? '#38534c' : '#293a41';
    context.fillRect(block.x - half, block.z - half, 2 * half, 2 * half);
    context.fillStyle = '#344951';
    for (const b of block.buildings) context.fillRect(b.x - b.width / 2, b.z - b.depth / 2, b.width, b.depth);
  }
  const nodes = new Map(city.laneGraph.nodes.map(node => [node.id, node]));
  context.lineWidth = 3.8;
  context.strokeStyle = '#58717a';
  context.lineCap = 'round';
  context.beginPath();
  for (const lane of city.laneGraph.edges) {
    const a = nodes.get(lane.from), b = nodes.get(lane.to);
    context.moveTo(a.x, a.z);
    context.lineTo(b.x, b.z);
  }
  context.stroke();

  function draw(canvas, center, pixels, rotation, state, now) {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#131e23';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rotation);
    ctx.scale(pixels, pixels);
    ctx.translate(-center.x, -center.z);
    ctx.drawImage(base, -edge, -edge, edge * 2, edge * 2);
    const colors = settings.accessibleColors
      ? { route: '#56b4e9', police: '#e69f00', crime: '#cc79a7' }
      : { route: '#65e6d2', police: '#fc6972', crime: '#ffcb75' };
    const { points, waypoint } = navigation;
    if (points.length) {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].z);
      for (const p of points) ctx.lineTo(p.x, p.z);
      ctx.strokeStyle = colors.route;
      ctx.lineWidth = 2.7 / pixels;
      ctx.stroke();
    }
    function blip(p, color, radius, square = false) {
      if (!Number.isFinite(p?.x) || !Number.isFinite(p.z)) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      if (square) ctx.rect(p.x - radius / pixels, p.z - radius / pixels, 2 * radius / pixels, 2 * radius / pixels);
      else ctx.arc(p.x, p.z, radius / pixels, 0, Math.PI * 2);
      ctx.fill();
    }
    const wanted = state.wanted;
    if (wanted.searchRadius && wanted.lastSeen) {
      ctx.beginPath();
      ctx.arc(wanted.lastSeen.x, wanted.lastSeen.z, wanted.searchRadius, 0, Math.PI * 2);
      ctx.fillStyle = colors.police + '30';
      ctx.fill();
      ctx.strokeStyle = colors.police;
      ctx.lineWidth = 1 / pixels;
      ctx.stroke();
    }
    for (const point of state.police) blip(point, wanted.stars && !settings.reducedMotion && now % 650 > 325
      ? '#fff4dc' : colors.police, 4, true);
    for (const point of state.crimes) blip(point, colors.crime, 3.5);
    const markerColors = {
      'mission-enemy': colors.police, 'mission-target': '#fae08a', 'mission-objective': colors.route,
      'mission-start': '#efbc65', safehouse: '#9fe5fa',
    };
    for (const point of state.markers) {
      const icon = markerIcons[point.kind];
      if (!icon) {
        blip(point, markerColors[point.kind] ?? '#d4a9ff', 4, point.kind !== 'mission-enemy');
        continue;
      }
      const [letter, color] = icon;
      ctx.save();
      ctx.translate(point.x, point.z);
      ctx.rotate(-rotation);
      ctx.scale(1 / pixels, 1 / pixels);
      ctx.fillStyle = '#18262b';
      ctx.fillRect(-6, -6, 12, 12);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.strokeRect(-5.5, -5.5, 11, 11);
      ctx.fillStyle = color;
      ctx.font = 'bold 9px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(letter, 0, .4);
      ctx.restore();
    }
    blip(state.car, '#9ccaff', 4, true);
    blip(waypoint, colors.route, 5);
    ctx.translate(state.position.x, state.position.z);
    ctx.rotate(Math.PI - state.heading);
    ctx.scale(1 / pixels, 1 / pixels);
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
  }
  return draw;
}
