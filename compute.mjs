import { buildGraph, solve } from './route.mjs';

self.onmessage = ({ data: { dataset, center, radius, seed } }) => {
  try {
    const graph = buildGraph(dataset, center, radius);
    const result = solve(graph, { seed, budget: 1300, attempts: 44 });
    const roads = [...graph.edges.values()].map(edge => [graph.nodes.get(edge.a), graph.nodes.get(edge.b)]);
    self.postMessage({ result, roads });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
