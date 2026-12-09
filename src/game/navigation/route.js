export function createNavigation({ THREE, scene, scheduler }) {
  const requestId = Symbol('waypoint');
  const material = new THREE.LineBasicMaterial({ color: 0x5bddcc, transparent: true, opacity: .48, depthWrite: false });
  const line = new THREE.Line(new THREE.BufferGeometry(), material);
  line.visible = false;
  scene.add(line);
  let waypoint, arrival, points = [], revision = -1, nextCheck = -Infinity, pending = false;
  return {
    get waypoint() { return waypoint; },
    get points() { return points; },
    set(point) {
      scheduler.paths.cancel(requestId);
      waypoint = point;
      arrival = null;
      points = [];
      line.visible = pending = false;
      nextCheck = -Infinity;
    },
    update(now, position, level, traffic, heading) {
      line.visible = level >= 2 && points.length > 1;
      if (!waypoint || pending || now < nextCheck) return;
      nextCheck = now + 650;
      if (arrival && Math.hypot(position.x - arrival.x, position.z - arrival.z,
          ((position.y ?? 0) - (arrival.y ?? 0)) * 1.8) < 8) {
        this.set(null);
        return;
      }
      const { network, nearestLane, project, sample } = traffic;
      if (revision === network.version && points.some((b, i) => {
        if (!i) return false;
        const a = points[i - 1], dx = b.x - a.x, dz = b.z - a.z;
        const t = Math.max(0, Math.min(1, ((position.x - a.x) * dx + (position.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
        const height = (a.y ?? 0) + ((b.y ?? 0) - (a.y ?? 0)) * t;
        return Math.hypot(position.x - a.x - dx * t, position.z - a.z - dz * t) < 13 &&
          Math.abs((position.y ?? 0) - height) < 2.6;
      })) return;
      let from = nearestLane(position);
      if (heading !== undefined && from) {
        let best = Infinity;
        for (const lane of network.lanes) {
          if (network.isClosed(lane.id)) continue;
          const at = project(lane, position);
          const score = at.distance + 8 * (1 - Math.cos(at.yaw - heading));
          if (score >= best) continue;
          from = lane;
          best = score;
        }
      }
      let to = nearestLane(waypoint);
      let destinationDistance = to ? project(to, waypoint).distance : Infinity;
      for (const edge of network.byId.values()) {
        if (edge.turn !== 'straight' || network.isClosed(edge.id)) continue;
        // A click on a nearby junction may fit two roads. Keep it on the current approach
        // when the straight connector is within the width of one lane of the closest snap.
        const distance = project(edge, waypoint).distance - (edge.incoming === from?.id ? 3 : 0);
        if (distance >= destinationDistance) continue;
        to = edge;
        destinationDistance = distance;
      }
      if (!from || !to) return;
      const start = project(from, position).s, end = project(to, waypoint).s;
      arrival = sample(to, end);
      revision = network.version;
      pending = true;
      scheduler.paths.request(requestId, () => {
        if (from.id !== to.id || end >= start) return network.route(from.id, to.id);
        const turn = from.next.find(id => !network.isClosed(id) &&
          !network.isClosed(network.byId.get(id).outgoing));
        const rest = turn && network.route(turn, to.id);
        return rest ? [from.id, ...rest] : null;
      }, path => {
        pending = false;
        points = path?.flatMap((id, i) => {
          const edge = network.byId.get(id);
          const lo = i === 0 ? start : 0, hi = i === path.length - 1 ? end : edge.length;
          return [sample(edge, lo), ...edge.segments.filter(segment => segment.start > lo && segment.start < hi)
            .map(segment => segment.a), sample(edge, hi)];
        }) ?? [];
        line.geometry.dispose();
        line.geometry = new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(p.x, (p.y ?? 0) + .06, p.z)));
      });
    },
    dispose() {
      scheduler.paths.cancel(requestId);
      line.removeFromParent();
      line.geometry.dispose();
      material.dispose();
    },
  };
}
