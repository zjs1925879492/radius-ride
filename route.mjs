const earthRadius = 6_371_008.8;
const radians = Math.PI / 180;
const commonRoads = new Set(['cycleway', 'residential', 'living_street', 'unclassified', 'tertiary', 'secondary', 'service', 'road']);
const excludedRoads = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'steps', 'construction', 'proposed', 'raceway']);
const allowed = new Set(['yes', 'designated', 'permissive', 'official']);
const denied = new Set(['no', 'private', 'customers', 'delivery', 'destination', 'permit', 'use_sidepath', 'dismount', 'agricultural', 'forestry']);
const carriagewayTypes = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'road']);
const parallelCosine = Math.cos(18 * radians);
const corridorWidth = 30;
const roadGridSize = 80;

export function distance(a, b) {
  const term = Math.sin((b.lat - a.lat) * radians / 2) ** 2
    + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin((b.lon - a.lon) * radians / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(term)));
}

export function offset(center, east, north) {
  const angle = Math.hypot(east, north) / earthRadius;
  const bearing = Math.atan2(east, north);
  const lat = center.lat * radians;
  const targetLat = Math.asin(Math.sin(lat) * Math.cos(angle) + Math.cos(lat) * Math.sin(angle) * Math.cos(bearing));
  const lon = center.lon + Math.atan2(Math.sin(bearing) * Math.sin(angle) * Math.cos(lat), Math.cos(angle) - Math.sin(lat) * Math.sin(targetLat)) / radians;
  return { lat: targetLat / radians, lon: ((lon + 540) % 360) - 180 };
}

export function roadDirections(tags) {
  if (!tags.highway || excludedRoads.has(tags.highway) || tags.motorroad === 'yes') return [false, false];
  if (['access', 'vehicle', 'bicycle', 'oneway', 'oneway:bicycle', 'bicycle:forward', 'bicycle:backward'].some(key => tags[`${key}:conditional`])) return [false, false];
  const canUse = direction => {
    const bicycle = tags[`bicycle:${direction}`] ?? tags.bicycle;
    if (allowed.has(bicycle)) return true;
    return !denied.has(bicycle) && !denied.has(tags[`vehicle:${direction}`] ?? tags.vehicle ?? tags[`access:${direction}`] ?? tags.access)
      && commonRoads.has(tags.highway);
  };
  const oneway = tags['oneway:bicycle'] ?? tags.oneway ?? (tags.junction === 'roundabout' ? 'yes' : 'no');
  return [canUse('forward') && oneway !== '-1' && oneway !== 'reverse', canUse('backward') && !['yes', 'true', '1'].includes(oneway)];
}

function isBarrier(tags = {}) {
  if (allowed.has(tags.bicycle)) return false;
  if (denied.has(tags.bicycle ?? tags.vehicle ?? tags.access)) return true;
  return Boolean(tags.barrier && !['no', 'bollard', 'cycle_barrier', 'entrance'].includes(tags.barrier));
}

function addRestrictions(elements) {
  const forbiddenWays = new Set();
  const restrictions = new Map();
  for (const relation of elements) {
    if (relation.type !== 'relation' || !relation.tags?.type?.startsWith('restriction')) continue;
    const tags = relation.tags;
    const kind = tags['restriction:bicycle'] ?? tags.restriction ?? tags['restriction:bicycle:conditional'] ?? tags['restriction:conditional'];
    if (!kind || (!tags['restriction:bicycle'] && !tags['restriction:bicycle:conditional'] && tags.except?.split(/[;, ]+/).includes('bicycle'))) continue;
    const via = relation.members.filter(member => member.role === 'via');
    const from = relation.members.filter(member => member.role === 'from' && member.type === 'way');
    const to = relation.members.filter(member => member.role === 'to' && member.type === 'way').map(member => member.ref);
    for (const member of from) {
      if (via.length !== 1 || via[0].type !== 'node' || !to.length) {
        forbiddenWays.add(member.ref);
        continue;
      }
      const key = `${via[0].ref}:${member.ref}`;
      const rules = restrictions.get(key) ?? [];
      rules.push({ only: kind.startsWith('only_'), uTurn: kind.startsWith('no_u_turn'), to });
      restrictions.set(key, rules);
    }
  }
  return { forbiddenWays, restrictions };
}

export function turnAllowed(graph, incoming, outgoing) {
  if (!incoming || !outgoing) return true;
  const rules = graph.restrictions.get(`${outgoing.from}:${incoming.way}`) ?? [];
  return rules.every(rule => {
    const matches = rule.to.includes(outgoing.way) && (!rule.uTurn || incoming.from === outgoing.to);
    return rule.only ? matches : !matches;
  });
}

function roadIdentity(tags, field) {
  return (tags[`is_sidepath:of:${field}`] ?? tags[field] ?? '').normalize('NFKC').trim().toLowerCase();
}

function roadLevel(tags) {
  const marked = key => tags[key] && tags[key] !== 'no';
  return `${tags.layer ?? '0'}:${marked('bridge') ? 'bridge' : marked('tunnel') ? 'tunnel' : 'ground'}`;
}

function trafficDirection(tags) {
  if (['yes', 'true', '1'].includes(tags.oneway)) return 1;
  if (['-1', 'reverse'].includes(tags.oneway)) return -1;
  return 0;
}

function maximumSeparation(a, b, alignment) {
  if (a.way === b.way || a.level !== b.level) return 0;
  if (a.name && b.name && a.name !== b.name) return 0;
  if (a.name && a.name === b.name) return corridorWidth;
  if (a.ref && a.ref === b.ref && (a.highway === b.highway || a.sidepath || b.sidepath)) return corridorWidth;
  if ((a.sidepath && carriagewayTypes.has(b.highway)) || (b.sidepath && carriagewayTypes.has(a.highway))) return 17;
  if (a.highway !== b.highway || !carriagewayTypes.has(a.highway)) return 0;
  if (alignment * a.direction * b.direction >= 0) return 0;
  return a.dual && b.dual ? corridorWidth : 17;
}

function overlappingRoads(a, b) {
  if (a.span > b.span) [a, b] = [b, a];
  const alignment = a.ux * b.ux + a.uy * b.uy;
  if (Math.abs(alignment) < parallelCosine) return false;
  const separation = maximumSeparation(a, b, alignment);
  if (!separation) return false;

  // Measure lateral separation along the portion that both road lines cover.
  const x = b.x - a.x;
  const y = b.y - a.y;
  const start = x * a.ux + y * a.uy;
  const finish = start + b.span * alignment;
  const lower = Math.max(0, Math.min(start, finish));
  const upper = Math.min(a.span, Math.max(start, finish));
  if (upper - lower < Math.min(5, Math.max(1, a.span * 0.35))) return false;
  const lateral = x * a.uy - y * a.ux;
  const slope = (b.ux * a.uy - b.uy * a.ux) / alignment;
  return Math.abs(lateral + (lower - start) * slope) <= separation
    && Math.abs(lateral + (upper - start) * slope) <= separation;
}

function roadConflicts(edges, nodes, center) {
  const cells = new Map();
  const conflicts = new Map();
  const scale = earthRadius * radians;
  const eastScale = scale * Math.cos(center.lat * radians);
  const project = point => [(((point.lon - center.lon + 540) % 360) - 180) * eastScale, (point.lat - center.lat) * scale];
  for (const [key, edge] of edges) {
    const { way, tags } = edge;
    const [x, y] = project(nodes.get(edge.a));
    const [endX, endY] = project(nodes.get(edge.b));
    const span = Math.hypot(endX - x, endY - y);
    const line = {
      key, way, x, y, span, ux: (endX - x) / span, uy: (endY - y) / span,
      name: roadIdentity(tags, 'name'), ref: roadIdentity(tags, 'ref'), highway: tags.highway,
      level: roadLevel(tags), direction: trafficDirection(tags), dual: tags.dual_carriageway === 'yes',
      sidepath: tags.is_sidepath === 'yes' || Boolean(tags['is_sidepath:of']),
    };
    const checked = new Set();
    for (let row = Math.floor((Math.min(y, endY) - corridorWidth) / roadGridSize); row <= Math.floor(Math.max(y, endY) / roadGridSize); row++) {
      for (let column = Math.floor((Math.min(x, endX) - corridorWidth) / roadGridSize); column <= Math.floor(Math.max(x, endX) / roadGridSize); column++) {
        const cell = `${row}:${column}`;
        const nearby = cells.get(cell) ?? [];
        for (const other of nearby) {
          if (checked.has(other.key)) continue;
          checked.add(other.key);
          if (!overlappingRoads(line, other)) continue;
          if (!conflicts.has(key)) conflicts.set(key, new Set());
          if (!conflicts.has(other.key)) conflicts.set(other.key, new Set());
          conflicts.get(key).add(other.key);
          conflicts.get(other.key).add(key);
        }
        nearby.push(line);
        cells.set(cell, nearby);
      }
    }
  }
  return conflicts;
}

function reserveRoad(graph, used, key) {
  used.add(key);
  for (const conflict of graph.conflicts.get(key) ?? []) used.add(conflict);
}

export function buildGraph(data, center, radius) {
  const elements = data.elements;
  const { forbiddenWays, restrictions } = addRestrictions(elements);
  const nodes = new Map();
  for (const element of elements) {
    if (element.type !== 'node' || isBarrier(element.tags)) continue;
    const away = distance(center, element);
    if (away <= radius - 0.02) nodes.set(element.id, { lat: element.lat, lon: element.lon, away });
  }
  const edges = new Map();
  const outgoing = new Map();
  const incoming = new Map();
  for (const way of elements) {
    if (way.type !== 'way' || forbiddenWays.has(way.id)) continue;
    const tags = way.tags ?? {};
    const [forward, backward] = roadDirections(tags);
    if (!forward && !backward) continue;
    for (let i = 1; i < way.nodes.length; i++) {
      const a = way.nodes[i - 1];
      const b = way.nodes[i];
      if (!nodes.has(a) || !nodes.has(b) || a === b) continue;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (edges.has(key)) continue;
      const length = distance(nodes.get(a), nodes.get(b));
      if (length < 0.01) continue;
      edges.set(key, { a, b, length, way: way.id, tags });
      for (const [from, to, permitted] of [[a, b, forward], [b, a, backward]]) {
        if (!permitted) continue;
        const arc = { key, from, to, way: way.id, length };
        if (!outgoing.has(from)) outgoing.set(from, []);
        if (!incoming.has(to)) incoming.set(to, []);
        outgoing.get(from).push(arc);
        incoming.get(to).push(arc);
      }
    }
  }
  return { nodes, edges, outgoing, incoming, restrictions, conflicts: roadConflicts(edges, nodes, center) };
}

function randomFrom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function returnPath(graph, start, first, used, next) {
  const states = [{ arc: first, parent: -1 }];
  const visited = new Set([`${first.from}:${first.to}`]);
  for (let index = 0; index < states.length; index++) {
    const { arc } = states[index];
    if (arc.to === start && turnAllowed(graph, arc, next)) {
      const path = [];
      const seen = new Set();
      for (let cursor = index; cursor >= 0; cursor = states[cursor].parent) {
        const step = states[cursor].arc;
        if (seen.has(step.key)) break;
        reserveRoad(graph, seen, step.key);
        path.push(step);
        if (cursor === 0) return path.reverse();
      }
    }
    for (const candidate of graph.outgoing.get(arc.to) ?? []) {
      const stateKey = `${candidate.from}:${candidate.to}`;
      if (candidate.key === first.key || used.has(candidate.key) || visited.has(stateKey) || !turnAllowed(graph, arc, candidate)) continue;
      const conflicts = graph.conflicts.get(candidate.key);
      if (conflicts || visited.has(`${candidate.to}:${candidate.from}`)) {
        let blocked = false;
        for (let cursor = index; cursor >= 0; cursor = states[cursor].parent) {
          const key = states[cursor].arc.key;
          if (key !== candidate.key && !conflicts?.has(key)) continue;
          blocked = true;
          break;
        }
        if (blocked) continue;
      }
      visited.add(stateKey);
      states.push({ arc: candidate, parent: index });
    }
  }
  return null;
}

function growLoop(graph, start, random, deadline) {
  const route = [];
  const used = new Set();
  let length = 0;
  while (performance.now() < deadline) {
    const choices = [];
    for (let index = 0; index <= route.length; index++) {
      const previous = route[index - 1];
      const next = route[index];
      const anchor = previous?.to ?? start;
      for (const arc of graph.outgoing.get(anchor) ?? []) {
        if (!used.has(arc.key) && turnAllowed(graph, previous, arc)) choices.push({ index, anchor, arc, next, order: random() });
      }
    }
    choices.sort((a, b) => a.order - b.order);
    let cycleFound = false;
    for (const choice of choices) {
      if (performance.now() >= deadline) break;
      const cycle = returnPath(graph, choice.anchor, choice.arc, used, choice.next);
      if (!cycle) continue;
      route.splice(choice.index, 0, ...cycle);
      for (const arc of cycle) {
        reserveRoad(graph, used, arc.key);
        length += arc.length;
      }
      cycleFound = true;
      break;
    }
    if (!cycleFound) break;
  }
  return { route, length };
}

export function solve(graph, { seed = 1, budget = 1000, attempts = 32 } = {}) {
  const deadline = performance.now() + budget;
  const random = randomFrom(seed);
  const starts = [...graph.outgoing.keys()]
    .filter(id => (graph.incoming.get(id) ?? []).some(arc => graph.outgoing.get(id).some(out => out.key !== arc.key)))
    .sort((a, b) => graph.nodes.get(a).away - graph.nodes.get(b).away);
  let best = null;
  let start = null;
  for (let attempt = 0; attempt < attempts && performance.now() < deadline; attempt++) {
    if (start === null) {
      const nearest = starts[attempt];
      if (nearest === undefined || graph.nodes.get(nearest).away > 125) break;
      const candidate = growLoop(graph, nearest, random, Math.min(deadline, performance.now() + 65));
      if (candidate.route.length) {
        start = nearest;
        best = candidate;
      }
    } else {
      const candidate = growLoop(graph, start, random, Math.min(deadline, performance.now() + 65));
      if (candidate.length > best.length) best = candidate;
    }
  }
  if (!best) return null;
  const points = [start, ...best.route.map(arc => arc.to)].map(id => graph.nodes.get(id));
  let repeat = 0;
  const used = new Set();
  for (const arc of best.route) {
    if (used.has(arc.key)) repeat++;
    reserveRoad(graph, used, arc.key);
  }
  return {
    points,
    length: best.length,
    segments: best.route.length,
    repeat,
    farthest: points.reduce((maximum, point) => Math.max(maximum, point.away), 0),
    snap: graph.nodes.get(start).away,
  };
}

export function toGpx(result, radius) {
  const points = result.points.map(point => `      <trkpt lat="${point.lat.toFixed(8)}" lon="${point.lon.toFixed(8)}"/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="半径骑行" xmlns="http://www.topografix.com/GPX/1/1">\n  <trk>\n    <name>半径骑行 ${radius} m</name>\n    <trkseg>\n${points}\n    </trkseg>\n  </trk>\n</gpx>\n`;
}
