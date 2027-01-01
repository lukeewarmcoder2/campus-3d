export const CHUNK_SIZE = 16;
export const CHUNK_HEIGHT = 32;
export const CHUNK_VOLUME = CHUNK_SIZE * CHUNK_SIZE * CHUNK_HEIGHT;

export const BlockId = {
  Air: 0,
  Grass: 1,
  Road: 2,
  Wall: 3,
  Glass: 4,
  Roof: 5,
  Water: 6,
  TreeLeaf: 7,
  TreeTrunk: 8,
} as const;

export type BlockIdValue = (typeof BlockId)[keyof typeof BlockId];

export type RlePair = readonly [blockId: number, count: number];

export interface CampusChunkBounds {
  minCx: number;
  maxCx: number;
  minCz: number;
  maxCz: number;
}

export interface CampusChunkMap {
  originLat: number;
  originLon: number;
  voxelScale: number;
  rotationRad?: number;
  chunkSize: number;
  chunkHeight: number;
  bounds: CampusChunkBounds;
  chunks: Record<string, RlePair[]>;
}

// Y-major layout keeps horizontal terrain slices contiguous for compact RLE.
export function voxelIndex(lx: number, y: number, lz: number): number {
  return y * (CHUNK_SIZE * CHUNK_SIZE) + lz * CHUNK_SIZE + lx;
}

export function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export function worldToChunkCoord(w: number): number {
  return Math.floor(w / CHUNK_SIZE);
}

export function worldToLocalCoord(w: number, c: number): number {
  return w - c * CHUNK_SIZE;
}

export function encodeChunkRle(data: Uint8Array): RlePair[] {
  if (data.length === 0) {
    return [];
  }
  const pairs: RlePair[] = [];
  let current = data[0];
  let count = 1;
  for (let i = 1; i < data.length; i++) {
    const next = data[i];
    if (next === current) {
      count++;
    } else {
      pairs.push([current, count]);
      current = next;
      count = 1;
    }
  }
  pairs.push([current, count]);
  return pairs;
}

export function decodeChunkRle(
  pairs: readonly RlePair[],
  volume: number = CHUNK_VOLUME,
): Uint8Array {
  const out = new Uint8Array(volume);
  let offset = 0;
  for (let i = 0; i < pairs.length; i++) {
    const [blockId, count] = pairs[i];
    const end = Math.min(offset + count, volume);
    out.fill(blockId, offset, end);
    offset = end;
    if (offset >= volume) {
      break;
    }
  }
  return out;
}
