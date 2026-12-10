import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { initialCenter } from '../demo.mjs';
import { buildGraph, offset, solve } from '../route.mjs';

function sampleRoads(coordinates, ways) {
  const nodes = coordinates.map(([east, north], index) => ({
    type: 'node', id: index + 1, ...offset(initialCenter, east, north),
  }));
  return {
    elements: [...nodes, ...ways.map(([nodes, tags], index) => ({
      type: 'way', id: 100 + index, nodes, tags: { highway: 'secondary', ...tags },
    }))],
  };
}

test('opposing lanes cannot close a loop by retracing the same street', () => {
  const roads = sampleRoads([[0, 0], [130, 0], [130, 8], [0, 8]], [
    [[1, 2], { oneway: 'yes' }], [[3, 4], { oneway: 'yes' }],
    [[2, 3], {}], [[4, 1], {}],
  ]);
  const graph = buildGraph(roads, initialCenter, 1000);
  assert.ok(graph.conflicts.get('1:2').has('3:4'));
  assert.equal(solve(graph), null);
});

test('overlap is independent of direction and does not extend to other spans or levels', () => {
  const named = { name: '测试路', oneway: 'yes' };
  const graph = buildGraph(sampleRoads([
    [0, 0], [130, 0], [15, 9], [110, 9], [130, 9], [250, 9],
    [15, 2], [110, 2], [55, -50], [55, 50],
  ], [
    [[1, 2], named], [[3, 4], named], [[5, 6], named],
    [[7, 8], { ...named, layer: '1', bridge: 'yes' }], [[9, 10], named],
  ]), initialCenter, 1000);
  assert.deepEqual([...graph.conflicts.get('1:2')], ['3:4']);
});

test('Xuanwumen distinguishes mapped carriageways and still produces a valid loop', () => {
  const data = JSON.parse(readFileSync(new URL('../nanjing-roads.json', import.meta.url), 'utf8'));
  const graph = buildGraph(data, initialCenter, 1000);
  assert.ok([...graph.edges].some(([key, edge]) => edge.way === 422957216
    && [...(graph.conflicts.get(key) ?? [])].some(other => graph.edges.get(other).way === 385212526)));
  const result = solve(graph, { seed: 2, attempts: 44, budget: 1300 });
  assert.ok(result);
  const nodeIds = new Map([...graph.nodes].map(([id, point]) => [point, id]));
  const visited = new Set();
  const keys = result.points.map(point => nodeIds.get(point));
  for (let i = 1; i < keys.length; i++) {
    const edge = [keys[i - 1], keys[i]].sort((a, b) => a - b).join(':');
    assert.ok(!visited.has(edge));
    assert.ok([...(graph.conflicts.get(edge) ?? [])].every(other => !visited.has(other)));
    visited.add(edge);
  }
  assert.equal(result.points[0], result.points.at(-1));
  assert.ok(result.farthest < 1000);
  assert.equal(result.repeat, 0);
});
