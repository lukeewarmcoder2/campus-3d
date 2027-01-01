import {
  BlockId,
  CHUNK_HEIGHT,
  CHUNK_SIZE,
  decodeChunkRle,
  voxelIndex,
  worldToChunkCoord,
  worldToLocalCoord,
  type BlockIdValue,
  type CampusChunkBounds,
  type CampusChunkMap,
} from './types.ts';

export interface VoxelWorld {
  readonly bounds: CampusChunkBounds;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly chunks: readonly (Uint8Array | null)[];
  readonly loadedChunkCount: number;
}

export interface ChunkMeshData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
}

type Rgb = readonly [number, number, number];

function srgbChannelToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function hexToLinearRgb(hex: number): Rgb {
  return [
    srgbChannelToLinear((hex >> 16) & 0xff),
    srgbChannelToLinear((hex >> 8) & 0xff),
    srgbChannelToLinear(hex & 0xff),
  ];
}

const BLOCK_COLORS_LINEAR: Record<BlockIdValue, Rgb> = {
  [BlockId.Air]: [0, 0, 0],
  [BlockId.Grass]: hexToLinearRgb(0x6fa649),
  [BlockId.Road]: hexToLinearRgb(0x595e66),
  [BlockId.Wall]: hexToLinearRgb(0xdccbb4),
  [BlockId.Glass]: hexToLinearRgb(0x6fb5d6),
  [BlockId.Roof]: hexToLinearRgb(0x8c5548),
  [BlockId.Water]: hexToLinearRgb(0x3a85c9),
  [BlockId.TreeLeaf]: hexToLinearRgb(0x467e36),
  [BlockId.TreeTrunk]: hexToLinearRgb(0x6e4f34),
};

interface FaceDef {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly shade: number;
  readonly corners: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
}

// Verified outward CCW winding for right-handed coordinates: (v1-v0) x (v2-v0) == normal.
const FACES: readonly FaceDef[] = [
  {
    nx: 1,
    ny: 0,
    nz: 0,
    shade: 0.78,
    corners: [
      [1, 0, 1],
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
    ],
  },
  {
    nx: -1,
    ny: 0,
    nz: 0,
    shade: 0.78,
    corners: [
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0],
    ],
  },
  {
    nx: 0,
    ny: 1,
    nz: 0,
    shade: 1.0,
    corners: [
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 0],
    ],
  },
  {
    nx: 0,
    ny: -1,
    nz: 0,
    shade: 0.6,
    corners: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1],
    ],
  },
  {
    nx: 0,
    ny: 0,
    nz: 1,
    shade: 0.86,
    corners: [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
  },
  {
    nx: 0,
    ny: 0,
    nz: -1,
    shade: 0.86,
    corners: [
      [1, 0, 0],
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ],
  },
];

const SLICE_AREA = CHUNK_SIZE * CHUNK_SIZE;

export function createVoxelWorld(chunkMap: CampusChunkMap): VoxelWorld {
  const { bounds } = chunkMap;
  const gridWidth = bounds.maxCx - bounds.minCx + 1;
  const gridHeight = bounds.maxCz - bounds.minCz + 1;
  const chunks: (Uint8Array | null)[] = new Array(gridWidth * gridHeight).fill(null);
  let loadedChunkCount = 0;

  for (const [key, runs] of Object.entries(chunkMap.chunks)) {
    const commaIdx = key.indexOf(',');
    if (commaIdx === -1) {
      continue;
    }
    const cx = Number.parseInt(key.slice(0, commaIdx), 10);
    const cz = Number.parseInt(key.slice(commaIdx + 1), 10);
    if (
      !Number.isInteger(cx) ||
      !Number.isInteger(cz) ||
      cx < bounds.minCx ||
      cx > bounds.maxCx ||
      cz < bounds.minCz ||
      cz > bounds.maxCz
    ) {
      continue;
    }
    const slot = (cz - bounds.minCz) * gridWidth + (cx - bounds.minCx);
    chunks[slot] = decodeChunkRle(runs);
    loadedChunkCount++;
  }

  return { bounds, gridWidth, gridHeight, chunks, loadedChunkCount };
}

export function getChunk(world: VoxelWorld, cx: number, cz: number): Uint8Array | null {
  const { bounds } = world;
  if (cx < bounds.minCx || cx > bounds.maxCx || cz < bounds.minCz || cz > bounds.maxCz) {
    return null;
  }
  return world.chunks[(cz - bounds.minCz) * world.gridWidth + (cx - bounds.minCx)];
}

export function getWorldBlock(
  world: VoxelWorld,
  wx: number,
  y: number,
  wz: number,
): BlockIdValue {
  if (y < 0) {
    return BlockId.Grass;
  }
  if (y >= CHUNK_HEIGHT) {
    return BlockId.Air;
  }
  const cx = worldToChunkCoord(wx);
  const cz = worldToChunkCoord(wz);
  const chunk = getChunk(world, cx, cz);
  if (!chunk) {
    return BlockId.Air;
  }
  const lx = worldToLocalCoord(wx, cx);
  const lz = worldToLocalCoord(wz, cz);
  return chunk[voxelIndex(lx, y, lz)] as BlockIdValue;
}

function getBlockColor(blockId: number): Rgb {
  return BLOCK_COLORS_LINEAR[blockId as BlockIdValue] ?? BLOCK_COLORS_LINEAR[BlockId.Wall];
}

function hashCoord(wx: number, wz: number): number {
  let h = (wx * 374761393 + wz * 668265263) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return (h ^ (h >> 16)) >>> 0;
}

export function buildChunkMesh(world: VoxelWorld, cx: number, cz: number): ChunkMeshData {
  const chunk = getChunk(world, cx, cz);
  if (!chunk) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      colors: new Float32Array(0),
      indices: new Uint16Array(0),
      vertexCount: 0,
      triangleCount: 0,
    };
  }

  const baseWx = cx * CHUNK_SIZE;
  const baseWz = cz * CHUNK_SIZE;
  const posXChunk = getChunk(world, cx + 1, cz);
  const negXChunk = getChunk(world, cx - 1, cz);
  const posZChunk = getChunk(world, cx, cz + 1);
  const negZChunk = getChunk(world, cx, cz - 1);

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let vertexCount = 0;

  const isNeighborSolid = (
    lx: number,
    y: number,
    lz: number,
    idx: number,
    faceIdx: number,
  ): boolean => {
    switch (faceIdx) {
      case 0: // +X
        if (lx < CHUNK_SIZE - 1) return chunk[idx + 1] !== BlockId.Air;
        return posXChunk !== null && posXChunk[voxelIndex(0, y, lz)] !== BlockId.Air;
      case 1: // -X
        if (lx > 0) return chunk[idx - 1] !== BlockId.Air;
        return negXChunk !== null && negXChunk[voxelIndex(CHUNK_SIZE - 1, y, lz)] !== BlockId.Air;
      case 2: // +Y
        if (y < CHUNK_HEIGHT - 1) return chunk[idx + SLICE_AREA] !== BlockId.Air;
        return false;
      case 3: // -Y (underside below y=0 treated as solid to omit hidden ground bottoms)
        if (y > 0) return chunk[idx - SLICE_AREA] !== BlockId.Air;
        return true;
      case 4: // +Z
        if (lz < CHUNK_SIZE - 1) return chunk[idx + CHUNK_SIZE] !== BlockId.Air;
        return posZChunk !== null && posZChunk[voxelIndex(lx, y, 0)] !== BlockId.Air;
      case 5: // -Z
        if (lz > 0) return chunk[idx - CHUNK_SIZE] !== BlockId.Air;
        return negZChunk !== null && negZChunk[voxelIndex(lx, y, CHUNK_SIZE - 1)] !== BlockId.Air;
      default:
        return getWorldBlock(world, baseWx + lx, y, baseWz + lz) !== BlockId.Air;
    }
  };

  for (let y = 0; y < CHUNK_HEIGHT; y++) {
    const yOffset = y * SLICE_AREA;
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const rowOffset = yOffset + lz * CHUNK_SIZE;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const idx = rowOffset + lx;
        const blockId = chunk[idx];
        if (blockId === BlockId.Air) {
          continue;
        }
        const [rawR, rawG, rawB] = getBlockColor(blockId);
        let baseR = rawR;
        let baseG = rawG;
        let baseB = rawB;
        if (blockId === BlockId.Grass) {
          const h = hashCoord(baseWx + lx, baseWz + lz);
          const lum = 0.93 + ((h & 0xff) / 255) * 0.14;
          const warm = (((h >>> 8) & 0xff) / 255 - 0.5) * 0.04;
          baseR = Math.max(0, Math.min(1, rawR * (lum + warm)));
          baseG = Math.max(0, Math.min(1, rawG * lum));
          baseB = Math.max(0, Math.min(1, rawB * (lum - warm)));
        }

        for (let f = 0; f < FACES.length; f++) {
          if (isNeighborSolid(lx, y, lz, idx, f)) {
            continue;
          }
          const face = FACES[f];
          const r = baseR * face.shade;
          const g = baseG * face.shade;
          const b = baseB * face.shade;

          for (let c = 0; c < 4; c++) {
            const [ox, oy, oz] = face.corners[c];
            positions.push(lx + ox, y + oy, lz + oz);
            normals.push(face.nx, face.ny, face.nz);
            colors.push(r, g, b);
          }

          indices.push(
            vertexCount,
            vertexCount + 1,
            vertexCount + 2,
            vertexCount,
            vertexCount + 2,
            vertexCount + 3,
          );
          vertexCount += 4;
        }
      }
    }
  }

  const indexArray =
    vertexCount > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    indices: indexArray,
    vertexCount,
    triangleCount: indices.length / 3,
  };
}
