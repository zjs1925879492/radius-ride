import { offset } from './route.mjs';

export const initialCenter = { lat: 32.071492, lon: 118.7800241 };

export function makeDemo(center) {
  const size = 16;
  const elements = [];
  const idAt = (row, column) => row * (size + 1) + column + 1;
  for (let row = 0; row <= size; row++) {
    for (let column = 0; column <= size; column++) {
      const x = column - size / 2;
      const y = row - size / 2;
      const east = 185 * x + 27 * Math.sin(row * .83) * Math.sin(x * .55) + 6 * y;
      const north = 182 * y + 29 * Math.sin(column * .7) * Math.sin(y * .62) - 11 * x;
      elements.push({ type: 'node', id: idAt(row, column), ...offset(center, east, north) });
    }
  }
  const road = (a, b, oneway = 'no') => elements.push({ type: 'way', id: elements.length + 1, nodes: [a, b], tags: { highway: 'residential', oneway } });
  for (let row = 0; row <= size; row++) {
    for (let column = 0; column <= size; column++) {
      const current = idAt(row, column);
      if (column < size && (row * 7 + column * 11) % 13 > 0) road(current, idAt(row, column + 1), row % 7 === 2 ? 'yes' : 'no');
      if (row < size && (row * 11 + column * 7) % 17 > 1) road(current, idAt(row + 1, column), column % 7 === 3 ? '-1' : 'no');
      if (row < size && column < size && (row + column * 3) % 11 === 5) road(current, idAt(row + 1, column + 1));
    }
  }
  return { elements };
}
