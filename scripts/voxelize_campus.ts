import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BlockId,
  CHUNK_HEIGHT,
  CHUNK_SIZE,
  CHUNK_VOLUME,
  chunkKey,
  encodeChunkRle,
  voxelIndex,
  worldToChunkCoord,
  worldToLocalCoord,
  type BlockIdValue,
  type CampusChunkMap,
  type RlePair,
} from '../src/voxel/types.ts';

const ORIGIN_LAT = 28.458628;
const ORIGIN_LON = 77.494574;
const VOXEL_SCALE = 1;
const DEFAULT_MAX_EXTENT = 400;
const DEFAULT_BUILDING_HEIGHT = 10;
const METERS_PER_LEVEL = 3.5;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(SCRIPT_DIR, '..');
const INPUT_PATH = resolve(ROOT_DIR, 'public/data/campus.geojson');
const OUTPUT_PATH = resolve(ROOT_DIR, 'public/data/campus_chunks.json');

type LonLat = readonly [number, number];
type Ring = readonly LonLat[];
type LocalPoint = readonly [number, number];
type LocalRing = readonly LocalPoint[];
type Properties = Record<string, string>;

type GeoGeometry =
  | { type: 'Point'; coordinates: LonLat }
  | { type: 'LineString'; coordinates: Ring }
  | { type: 'MultiLineString'; coordinates: readonly Ring[] }
  | { type: 'Polygon'; coordinates: readonly Ring[] }
  | { type: 'MultiPolygon'; coordinates: readonly (readonly Ring[])[] };

interface GeoFeature {
  type: 'Feature';
  id?: string;
  properties: Properties;
  geometry: GeoGeometry;
}

interface GeoFeatureCollection {
  type: 'FeatureCollection';
  features: readonly GeoFeature[];
}

interface BBox2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface Archway {
  startWx: number;
  startWz: number;
  dx: number;
  dz: number;
  length: number;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

function isLonLat(val: unknown): val is LonLat {
  return (
    Array.isArray(val) &&
    val.length >= 2 &&
    typeof val[0] === 'number' &&
    typeof val[1] === 'number'
  );
}

function isRing(val: unknown): val is Ring {
  return Array.isArray(val) && val.every(isLonLat);
}

function parseProperties(raw: unknown): Properties {
  if (!isRecord(raw)) {
    return {};
  }
  const out: Properties = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      out[k] = v;
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      out[k] = String(v);
    }
  }
  return out;
}

function parseGeometry(raw: unknown): GeoGeometry | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return null;
  }
  const coords = raw.coordinates;
  switch (raw.type) {
    case 'Point':
      return isLonLat(coords) ? { type: 'Point', coordinates: coords } : null;
    case 'LineString':
      return isRing(coords) ? { type: 'LineString', coordinates: coords } : null;
    case 'MultiLineString':
      return Array.isArray(coords) && coords.every(isRing)
        ? { type: 'MultiLineString', coordinates: coords }
        : null;
    case 'Polygon':
      return Array.isArray(coords) && coords.every(isRing)
        ? { type: 'Polygon', coordinates: coords }
        : null;
    case 'MultiPolygon':
      return Array.isArray(coords) &&
        coords.every((poly) => Array.isArray(poly) && poly.every(isRing))
        ? { type: 'MultiPolygon', coordinates: coords }
        : null;
    default:
      return null;
  }
}

function parseGeoJson(raw: unknown): GeoFeatureCollection {
  if (!isRecord(raw) || raw.type !== 'FeatureCollection' || !Array.isArray(raw.features)) {
    throw new Error('Expected GeoJSON FeatureCollection');
  }
  const features: GeoFeature[] = [];
  for (const item of raw.features) {
    if (!isRecord(item) || item.type !== 'Feature') {
      continue;
    }
    const geometry = parseGeometry(item.geometry);
    if (!geometry) {
      continue;
    }
    features.push({
      type: 'Feature',
      id: typeof item.id === 'string' ? item.id : undefined,
      properties: parseProperties(item.properties),
      geometry,
    });
  }
  return { type: 'FeatureCollection', features };
}

class LocalProjection {
  private readonly originLat: number;
  private readonly originLon: number;
  private readonly voxelScale: number;
  private readonly metersPerDegLat: number;
  private readonly metersPerDegLon: number;
  private rotCos = 1;
  private rotSin = 0;

  constructor(originLat: number, originLon: number, voxelScale: number) {
    this.originLat = originLat;
    this.originLon = originLon;
    this.voxelScale = voxelScale;
    const phi = (originLat * Math.PI) / 180;
    // WGS84 local meters-per-degree approximations.
    this.metersPerDegLat =
      111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
    this.metersPerDegLon =
      111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  }

  setRotation(rotationRad: number): void {
    this.rotCos = Math.cos(rotationRad);
    this.rotSin = Math.sin(rotationRad);
  }

  projectUnrotated([lon, lat]: LonLat): LocalPoint {
    const x = ((lon - this.originLon) * this.metersPerDegLon) / this.voxelScale;
    const z = (-(lat - this.originLat) * this.metersPerDegLat) / this.voxelScale;
    return [x, z];
  }

  project(coord: LonLat): LocalPoint {
    const [x, z] = this.projectUnrotated(coord);
    return [x * this.rotCos - z * this.rotSin, x * this.rotSin + z * this.rotCos];
  }
}

function detectDominantRotationRad(
  buildings: readonly GeoFeature[],
  proj: LocalProjection,
): number {
  const bins = new Float64Array(90);
  const edges: { angleRad: number; len: number }[] = [];

  for (const feat of buildings) {
    const rings: readonly Ring[] =
      feat.geometry.type === 'Polygon'
        ? feat.geometry.coordinates
        : feat.geometry.type === 'MultiPolygon'
          ? feat.geometry.coordinates.flatMap((poly) => poly)
          : [];

    for (const ring of rings) {
      const pts = ring.map((c) => proj.projectUnrotated(c));
      for (let i = 0; i + 1 < pts.length; i++) {
        const dx = pts[i + 1][0] - pts[i][0];
        const dz = pts[i + 1][1] - pts[i][1];
        const len = Math.hypot(dx, dz);
        if (len < 1) {
          continue;
        }
        let deg = (Math.atan2(dz, dx) * 180) / Math.PI;
        deg = ((deg % 90) + 90) % 90;
        bins[Math.floor(deg) % 90] += len;
        edges.push({ angleRad: (deg * Math.PI) / 180, len });
      }
    }
  }

  let peakBin = 0;
  for (let i = 1; i < 90; i++) {
    if (bins[i] > bins[peakBin]) {
      peakBin = i;
    }
  }
  if (bins[peakBin] === 0) {
    return 0;
  }

  // Circular mean at 4x angle avoids wrap discontinuity across 0/90 degrees.
  const peakCenterDeg = peakBin + 0.5;
  let sumSin = 0;
  let sumCos = 0;
  for (const edge of edges) {
    const deg = (edge.angleRad * 180) / Math.PI;
    const rawDiff = Math.abs(deg - peakCenterDeg);
    const modDiff = Math.min(rawDiff, 90 - rawDiff);
    if (modDiff <= 4) {
      const a4 = edge.angleRad * 4;
      sumSin += Math.sin(a4) * edge.len;
      sumCos += Math.cos(a4) * edge.len;
    }
  }

  let meanRad = Math.atan2(sumSin, sumCos) / 4;
  if (meanRad < 0) {
    meanRad += Math.PI / 2;
  }
  // Choose closest right-angle alignment to minimize rotation from compass north.
  if (meanRad > Math.PI / 4) {
    meanRad -= Math.PI / 2;
  }
  return -meanRad;
}

class ChunkWorld {
  private readonly chunks = new Map<string, Uint8Array>();
  private readonly minWx: number;
  private readonly maxWx: number;
  private readonly minWz: number;
  private readonly maxWz: number;

  constructor(minWx: number, maxWx: number, minWz: number, maxWz: number) {
    this.minWx = minWx;
    this.maxWx = maxWx;
    this.minWz = minWz;
    this.maxWz = maxWz;
  }

  inBounds(wx: number, wz: number): boolean {
    return (
      wx >= this.minWx &&
      wx <= this.maxWx &&
      wz >= this.minWz &&
      wz <= this.maxWz
    );
  }

  get(wx: number, y: number, wz: number): BlockIdValue {
    if (y < 0 || y >= CHUNK_HEIGHT || !this.inBounds(wx, wz)) {
      return BlockId.Air;
    }
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const data = this.chunks.get(chunkKey(cx, cz));
    if (!data) {
      return BlockId.Air;
    }
    return data[voxelIndex(worldToLocalCoord(wx, cx), y, worldToLocalCoord(wz, cz))] as BlockIdValue;
  }

  set(wx: number, y: number, wz: number, blockId: BlockIdValue): void {
    if (y < 0 || y >= CHUNK_HEIGHT || !this.inBounds(wx, wz)) {
      return;
    }
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const key = chunkKey(cx, cz);
    let data = this.chunks.get(key);
    if (!data) {
      data = new Uint8Array(CHUNK_VOLUME);
      this.chunks.set(key, data);
    }
    const lx = worldToLocalCoord(wx, cx);
    const lz = worldToLocalCoord(wz, cz);
    data[voxelIndex(lx, y, lz)] = blockId;
  }

  fillGround(blockId: BlockIdValue): void {
    const minCx = worldToChunkCoord(this.minWx);
    const maxCx = worldToChunkCoord(this.maxWx);
    const minCz = worldToChunkCoord(this.minWz);
    const maxCz = worldToChunkCoord(this.maxWz);
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const data = new Uint8Array(CHUNK_VOLUME);
        data.fill(blockId, 0, CHUNK_SIZE * CHUNK_SIZE);
        this.chunks.set(chunkKey(cx, cz), data);
      }
    }
  }

  serialize(): {
    chunks: Record<string, RlePair[]>;
    nonAirVoxels: number;
    chunkCount: number;
  } {
    const out: Record<string, RlePair[]> = {};
    let nonAirVoxels = 0;
    let chunkCount = 0;
    const sortedKeys = Array.from(this.chunks.keys()).sort();

    for (const key of sortedKeys) {
      const data = this.chunks.get(key);
      if (!data) {
        continue;
      }
      let solid = 0;
      for (let i = 0; i < data.length; i++) {
        if (data[i] !== BlockId.Air) {
          solid++;
        }
      }
      if (solid === 0) {
        continue;
      }
      out[key] = encodeChunkRle(data);
      nonAirVoxels += solid;
      chunkCount++;
    }

    return { chunks: out, nonAirVoxels, chunkCount };
  }
}

function parseLeadingNumber(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const match = value.match(/^\s*(\d+(?:\.\d+)?)/);
  if (!match) {
    return null;
  }
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function resolveBuildingHeight(props: Properties): number {
  const rawHeight = parseLeadingNumber(props.height);
  if (rawHeight !== null) {
    return Math.max(3, Math.min(CHUNK_HEIGHT - 1, Math.round(rawHeight / VOXEL_SCALE)));
  }
  const rawLevels = parseLeadingNumber(props['building:levels']);
  if (rawLevels !== null) {
    return Math.max(
      3,
      Math.min(CHUNK_HEIGHT - 1, Math.round((rawLevels * METERS_PER_LEVEL) / VOXEL_SCALE)),
    );
  }
  return Math.min(CHUNK_HEIGHT - 1, Math.round(DEFAULT_BUILDING_HEIGHT / VOXEL_SCALE));
}

function resolveRoadHalfWidth(props: Properties): number {
  const explicitWidth = parseLeadingNumber(props.width);
  if (explicitWidth !== null) {
    return Math.max(0.5, explicitWidth / (2 * VOXEL_SCALE));
  }
  const lanes = parseLeadingNumber(props.lanes);
  if (lanes !== null) {
    return Math.max(1, (lanes * 3.2) / (2 * VOXEL_SCALE));
  }
  switch (props.highway) {
    case 'motorway':
    case 'trunk':
    case 'primary':
      return 3.5;
    case 'secondary':
    case 'tertiary':
      return 2.5;
    case 'residential':
    case 'unclassified':
    case 'living_street':
      return 2.0;
    case 'service':
    case 'track':
      return 1.5;
    case 'footway':
    case 'path':
    case 'pedestrian':
    case 'cycleway':
    case 'steps':
      return 0.75;
    default:
      return 1.5;
  }
}

function ringBBox(ring: LocalRing, maxExtent: number): BBox2D {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [x, z] = ring[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return {
    minX: Math.max(-maxExtent, Math.floor(minX)),
    maxX: Math.min(maxExtent, Math.ceil(maxX)),
    minZ: Math.max(-maxExtent, Math.floor(minZ)),
    maxZ: Math.min(maxExtent, Math.ceil(maxZ)),
  };
}

function toggleScanlineRing(
  ring: LocalRing,
  mask: Uint8Array,
  bbox: BBox2D,
  width: number,
  height: number,
): void {
  const crossings: number[] = [];
  for (let rz = 0; rz < height; rz++) {
    const pz = bbox.minZ + rz + 0.5;
    crossings.length = 0;

    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x1, z1] = ring[i];
      const [x2, z2] = ring[j];
      // Half-open Z interval avoids double-counting shared vertices.
      if ((z1 <= pz && z2 > pz) || (z2 <= pz && z1 > pz)) {
        const t = (pz - z1) / (z2 - z1);
        crossings.push(x1 + t * (x2 - x1));
      }
    }

    if (crossings.length < 2) {
      continue;
    }
    crossings.sort((a, b) => a - b);

    const rowOffset = rz * width;
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const startWx = Math.max(bbox.minX, Math.ceil(crossings[k] - 0.5));
      const endWx = Math.min(bbox.maxX, Math.floor(crossings[k + 1] - 0.5));
      for (let wx = startWx; wx <= endWx; wx++) {
        mask[rowOffset + (wx - bbox.minX)] ^= 1;
      }
    }
  }
}

interface RasterMask {
  bbox: BBox2D;
  width: number;
  height: number;
  data: Uint8Array;
}

function rasterizePolygonMask(rings: readonly LocalRing[], maxExtent: number): RasterMask | null {
  if (rings.length === 0 || rings[0].length < 3) {
    return null;
  }
  const bbox = ringBBox(rings[0], maxExtent);
  if (bbox.minX > bbox.maxX || bbox.minZ > bbox.maxZ) {
    return null;
  }
  const width = bbox.maxX - bbox.minX + 1;
  const height = bbox.maxZ - bbox.minZ + 1;
  const data = new Uint8Array(width * height);

  // Even-odd parity across outer and inner rings handles arbitrary holes.
  for (const ring of rings) {
    if (ring.length >= 3) {
      toggleScanlineRing(ring, data, bbox, width, height);
    }
  }

  return { bbox, width, height, data };
}

function findCourtyardArchways(mask: RasterMask): Archway[] {
  const { bbox, width, height, data } = mask;
  // 0 = unvisited empty, 1 = building footprint, 2 = exterior empty, 3 = visited hole.
  const labels = new Uint8Array(data);
  const queue: number[] = [];

  const enqueueBorderIfEmpty = (rx: number, rz: number): void => {
    const idx = rz * width + rx;
    if (labels[idx] === 0) {
      labels[idx] = 2;
      queue.push(idx);
    }
  };

  for (let rx = 0; rx < width; rx++) {
    enqueueBorderIfEmpty(rx, 0);
    enqueueBorderIfEmpty(rx, height - 1);
  }
  for (let rz = 0; rz < height; rz++) {
    enqueueBorderIfEmpty(0, rz);
    enqueueBorderIfEmpty(width - 1, rz);
  }

  const dirs: readonly [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let head = 0;
  while (head < queue.length) {
    const idx = queue[head++];
    const rx = idx % width;
    const rz = (idx - rx) / width;
    for (const [dx, dz] of dirs) {
      const nx = rx + dx;
      const nz = rz + dz;
      if (nx < 0 || nx >= width || nz < 0 || nz >= height) {
        continue;
      }
      const nIdx = nz * width + nx;
      if (labels[nIdx] === 0) {
        labels[nIdx] = 2;
        queue.push(nIdx);
      }
    }
  }

  const archways: Archway[] = [];

  for (let startIdx = 0; startIdx < labels.length; startIdx++) {
    if (labels[startIdx] !== 0) {
      continue;
    }

    const holeCells: number[] = [startIdx];
    labels[startIdx] = 3;
    let qHead = 0;
    while (qHead < holeCells.length) {
      const idx = holeCells[qHead++];
      const rx = idx % width;
      const rz = (idx - rx) / width;
      for (const [dx, dz] of dirs) {
        const nx = rx + dx;
        const nz = rz + dz;
        if (nx < 0 || nx >= width || nz < 0 || nz >= height) {
          continue;
        }
        const nIdx = nz * width + nx;
        if (labels[nIdx] === 0) {
          labels[nIdx] = 3;
          holeCells.push(nIdx);
        }
      }
    }

    // Ignore tiny 1-2 voxel rasterization pinholes.
    if (holeCells.length < 9) {
      continue;
    }

    let best: Archway | null = null;
    for (const idx of holeCells) {
      const rx = idx % width;
      const rz = (idx - rx) / width;

      for (const [dx, dz] of dirs) {
        const firstX = rx + dx;
        const firstZ = rz + dz;
        if (
          firstX < 0 ||
          firstX >= width ||
          firstZ < 0 ||
          firstZ >= height ||
          labels[firstZ * width + firstX] !== 1
        ) {
          continue;
        }

        let steps = 1;
        let cx = firstX;
        let cz = firstZ;
        let exitedToExterior = false;

        while (cx >= 0 && cx < width && cz >= 0 && cz < height) {
          const cell = labels[cz * width + cx];
          if (cell === 2) {
            exitedToExterior = true;
            break;
          }
          if (cell !== 1) {
            break;
          }
          cx += dx;
          cz += dz;
          steps++;
        }

        if (cx < 0 || cx >= width || cz < 0 || cz >= height) {
          exitedToExterior = true;
        }
        if (!exitedToExterior) {
          continue;
        }

        if (best === null || steps < best.length) {
          best = {
            startWx: bbox.minX + rx,
            startWz: bbox.minZ + rz,
            dx,
            dz,
            length: steps,
          };
        }
      }
    }

    if (best !== null) {
      archways.push(best);
    }
  }

  return archways;
}

function carveArchway(world: ChunkWorld, arch: Archway): void {
  const perpX = -arch.dz;
  const perpZ = arch.dx;

  for (let s = 0; s <= arch.length + 1; s++) {
    const cx = arch.startWx + arch.dx * s;
    const cz = arch.startWz + arch.dz * s;
    for (let w = -1; w <= 1; w++) {
      const wx = cx + perpX * w;
      const wz = cz + perpZ * w;
      world.set(wx, 0, wz, BlockId.Road);
      world.set(wx, 1, wz, BlockId.Air);
      world.set(wx, 2, wz, BlockId.Air);
      world.set(wx, 3, wz, BlockId.Air);
    }
  }
}

function projectPolygons(
  geom: GeoGeometry,
  proj: LocalProjection,
): LocalRing[][] {
  if (geom.type === 'Polygon') {
    return [geom.coordinates.map((ring) => ring.map((pt) => proj.project(pt)))];
  }
  if (geom.type === 'MultiPolygon') {
    return geom.coordinates.map((poly) =>
      poly.map((ring) => ring.map((pt) => proj.project(pt))),
    );
  }
  return [];
}

function rasterizeRoadLine(
  world: ChunkWorld,
  line: LocalRing,
  halfWidth: number,
  maxExtent: number,
): void {
  const halfWidthSq = halfWidth * halfWidth;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, az] = line[i];
    const [bx, bz] = line[i + 1];
    const minX = Math.max(-maxExtent, Math.floor(Math.min(ax, bx) - halfWidth));
    const maxX = Math.min(maxExtent, Math.ceil(Math.max(ax, bx) + halfWidth));
    const minZ = Math.max(-maxExtent, Math.floor(Math.min(az, bz) - halfWidth));
    const maxZ = Math.min(maxExtent, Math.ceil(Math.max(az, bz) + halfWidth));
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz;

    for (let wz = minZ; wz <= maxZ; wz++) {
      const pz = wz + 0.5;
      for (let wx = minX; wx <= maxX; wx++) {
        const px = wx + 0.5;
        let distSq: number;
        if (lenSq === 0) {
          distSq = (px - ax) * (px - ax) + (pz - az) * (pz - az);
        } else {
          const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
          const projX = ax + t * dx;
          const projZ = az + t * dz;
          distSq = (px - projX) * (px - projX) + (pz - projZ) * (pz - projZ);
        }
        if (distSq <= halfWidthSq) {
          world.set(wx, 0, wz, BlockId.Road);
        }
      }
    }
  }
}

function placeTree(world: ChunkWorld, wx: number, wz: number): void {
  world.set(wx, 1, wz, BlockId.TreeTrunk);
  world.set(wx, 2, wz, BlockId.TreeTrunk);
  world.set(wx, 3, wz, BlockId.TreeTrunk);

  for (let dy = 0; dy <= 2; dy++) {
    const radius = dy === 2 ? 1 : 2;
    const y = 3 + dy;
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx === 0 && dz === 0 && dy === 0) {
          continue;
        }
        if (Math.abs(dx) === radius && Math.abs(dz) === radius && dy < 2) {
          continue;
        }
        world.set(wx + dx, y, wz + dz, BlockId.TreeLeaf);
      }
    }
  }
}

function deterministicHash(x: number, z: number): number {
  let h = (x * 374761393 + z * 668265263) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return (h ^ (h >> 16)) >>> 0;
}

function isClearForTree(world: ChunkWorld, wx: number, wz: number): boolean {
  if (Math.hypot(wx, wz) < 10) {
    return false;
  }
  if (world.get(wx, 0, wz) !== BlockId.Grass) {
    return false;
  }
  for (let dz = -2; dz <= 2; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      const ground = world.get(wx + dx, 0, wz + dz);
      if (ground === BlockId.Road || ground === BlockId.Water) {
        return false;
      }
    }
  }
  for (let dz = -4; dz <= 4; dz++) {
    for (let dx = -4; dx <= 4; dx++) {
      if (world.get(wx + dx, 1, wz + dz) !== BlockId.Air) {
        return false;
      }
    }
  }
  return true;
}

function scatterProceduralTrees(world: ChunkWorld, bounds: BBox2D): number {
  let placed = 0;
  const step = 9;

  for (let baseWz = bounds.minZ + 5; baseWz <= bounds.maxZ - 5; baseWz += step) {
    for (let baseWx = bounds.minX + 5; baseWx <= bounds.maxX - 5; baseWx += step) {
      const h = deterministicHash(baseWx, baseWz);
      if (h % 5 >= 2) {
        continue;
      }
      const wx = baseWx + ((h >>> 4) % 5) - 2;
      const wz = baseWz + ((h >>> 8) % 5) - 2;
      if (!world.inBounds(wx, wz) || !isClearForTree(world, wx, wz)) {
        continue;
      }
      placeTree(world, wx, wz);
      placed++;
    }
  }

  return placed;
}

function rasterizeBuilding(
  world: ChunkWorld,
  mask: RasterMask,
  height: number,
): void {
  const { bbox, width, height: maskH, data } = mask;
  const isInside = (rx: number, rz: number): boolean =>
    rx >= 0 && rx < width && rz >= 0 && rz < maskH && data[rz * width + rx] === 1;

  for (let rz = 0; rz < maskH; rz++) {
    const wz = bbox.minZ + rz;
    for (let rx = 0; rx < width; rx++) {
      if (data[rz * width + rx] === 0) {
        continue;
      }
      const wx = bbox.minX + rx;
      world.set(wx, 0, wz, BlockId.Wall);
      world.set(wx, height, wz, BlockId.Roof);

      const isEdge =
        !isInside(rx - 1, rz) ||
        !isInside(rx + 1, rz) ||
        !isInside(rx, rz - 1) ||
        !isInside(rx, rz + 1);
      if (!isEdge) {
        continue;
      }

      for (let y = 1; y < height; y++) {
        const isWindow =
          y >= 2 &&
          y < height - 1 &&
          (y - 1) % 3 !== 0 &&
          ((wx + wz) & 1) === 0;
        world.set(wx, y, wz, isWindow ? BlockId.Glass : BlockId.Wall);
      }
    }
  }
}

function fillMaskAtY0(
  world: ChunkWorld,
  mask: RasterMask,
  blockId: BlockIdValue,
): void {
  const { bbox, width, height, data } = mask;
  for (let rz = 0; rz < height; rz++) {
    const wz = bbox.minZ + rz;
    const rowOffset = rz * width;
    for (let rx = 0; rx < width; rx++) {
      if (data[rowOffset + rx] === 1) {
        world.set(bbox.minX + rx, 0, wz, blockId);
      }
    }
  }
}

function parseMaxExtent(argv: readonly string[]): number {
  const idx = argv.indexOf('--max-extent');
  if (idx === -1 || idx + 1 >= argv.length) {
    return DEFAULT_MAX_EXTENT;
  }
  const parsed = Number.parseInt(argv[idx + 1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_EXTENT;
}

function computeCampusBounds(
  collection: GeoFeatureCollection,
  proj: LocalProjection,
  maxExtent: number,
): BBox2D {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const include = ([x, z]: LocalPoint): void => {
    const cx = Math.max(-maxExtent, Math.min(maxExtent, x));
    const cz = Math.max(-maxExtent, Math.min(maxExtent, z));
    if (cx < minX) minX = cx;
    if (cx > maxX) maxX = cx;
    if (cz < minZ) minZ = cz;
    if (cz > maxZ) maxZ = cz;
  };

  for (const feat of collection.features) {
    const g = feat.geometry;
    if (g.type === 'Point') {
      include(proj.project(g.coordinates));
    } else if (g.type === 'LineString') {
      for (const pt of g.coordinates) include(proj.project(pt));
    } else if (g.type === 'MultiLineString') {
      for (const line of g.coordinates) {
        for (const pt of line) include(proj.project(pt));
      }
    } else if (g.type === 'Polygon') {
      for (const ring of g.coordinates) {
        for (const pt of ring) include(proj.project(pt));
      }
    } else if (g.type === 'MultiPolygon') {
      for (const poly of g.coordinates) {
        for (const ring of poly) {
          for (const pt of ring) include(proj.project(pt));
        }
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: -64, maxX: 63, minZ: -64, maxZ: 63 };
  }

  const minCx = worldToChunkCoord(Math.floor(minX));
  const maxCx = worldToChunkCoord(Math.ceil(maxX));
  const minCz = worldToChunkCoord(Math.floor(minZ));
  const maxCz = worldToChunkCoord(Math.ceil(maxZ));

  return {
    minX: minCx * CHUNK_SIZE,
    maxX: (maxCx + 1) * CHUNK_SIZE - 1,
    minZ: minCz * CHUNK_SIZE,
    maxZ: (maxCz + 1) * CHUNK_SIZE - 1,
  };
}

function main(): void {
  const maxExtent = parseMaxExtent(process.argv.slice(2));
  const rawText = readFileSync(INPUT_PATH, 'utf-8');
  const collection = parseGeoJson(JSON.parse(rawText));
  const proj = new LocalProjection(ORIGIN_LAT, ORIGIN_LON, VOXEL_SCALE);

  const waterFeatures: GeoFeature[] = [];
  const roadAreas: GeoFeature[] = [];
  const roadLines: GeoFeature[] = [];
  const woods: GeoFeature[] = [];
  const trees: GeoFeature[] = [];
  const buildings: GeoFeature[] = [];

  for (const feat of collection.features) {
    const props = feat.properties;
    const isPoly = feat.geometry.type === 'Polygon' || feat.geometry.type === 'MultiPolygon';
    if ('building' in props && isPoly) {
      buildings.push(feat);
    } else if (props.natural === 'water' && isPoly) {
      waterFeatures.push(feat);
    } else if (props.natural === 'wood' && isPoly) {
      woods.push(feat);
    } else if (props.natural === 'tree' && feat.geometry.type === 'Point') {
      trees.push(feat);
    } else if ((props.amenity === 'parking' || props.area === 'yes') && isPoly) {
      roadAreas.push(feat);
    } else if (
      'highway' in props &&
      (feat.geometry.type === 'LineString' || feat.geometry.type === 'MultiLineString')
    ) {
      roadLines.push(feat);
    }
  }

  const rotationRad = detectDominantRotationRad(buildings, proj);
  proj.setRotation(rotationRad);

  const worldBounds = computeCampusBounds(collection, proj, maxExtent);
  const world = new ChunkWorld(
    worldBounds.minX,
    worldBounds.maxX,
    worldBounds.minZ,
    worldBounds.maxZ,
  );
  world.fillGround(BlockId.Grass);

  for (const feat of waterFeatures) {
    for (const poly of projectPolygons(feat.geometry, proj)) {
      const mask = rasterizePolygonMask(poly, maxExtent);
      if (mask) fillMaskAtY0(world, mask, BlockId.Water);
    }
  }

  for (const feat of roadAreas) {
    for (const poly of projectPolygons(feat.geometry, proj)) {
      const mask = rasterizePolygonMask(poly, maxExtent);
      if (mask) fillMaskAtY0(world, mask, BlockId.Road);
    }
  }

  for (const feat of roadLines) {
    const halfWidth = resolveRoadHalfWidth(feat.properties);
    if (feat.geometry.type === 'LineString') {
      const line = feat.geometry.coordinates.map((pt) => proj.project(pt));
      rasterizeRoadLine(world, line, halfWidth, maxExtent);
    } else if (feat.geometry.type === 'MultiLineString') {
      for (const seg of feat.geometry.coordinates) {
        const line = seg.map((pt) => proj.project(pt));
        rasterizeRoadLine(world, line, halfWidth, maxExtent);
      }
    }
  }

  const archways: Archway[] = [];
  for (const feat of buildings) {
    const height = resolveBuildingHeight(feat.properties);
    for (const poly of projectPolygons(feat.geometry, proj)) {
      const mask = rasterizePolygonMask(poly, maxExtent);
      if (!mask) {
        continue;
      }
      rasterizeBuilding(world, mask, height);
      if (poly.length > 1) {
        for (const arch of findCourtyardArchways(mask)) {
          archways.push(arch);
        }
      }
    }
  }

  // Carve archways after all buildings are placed so neighbors cannot reseal exits.
  for (const arch of archways) {
    carveArchway(world, arch);
  }

  for (const feat of woods) {
    for (const poly of projectPolygons(feat.geometry, proj)) {
      const mask = rasterizePolygonMask(poly, maxExtent);
      if (!mask) continue;
      for (let rz = 0; rz < mask.height; rz += 6) {
        const wz = mask.bbox.minZ + rz;
        for (let rx = 0; rx < mask.width; rx += 6) {
          const wx = mask.bbox.minX + rx;
          if (mask.data[rz * mask.width + rx] === 1 && deterministicHash(wx, wz) % 3 !== 0) {
            placeTree(world, wx, wz);
          }
        }
      }
    }
  }

  for (const feat of trees) {
    if (feat.geometry.type === 'Point') {
      const [x, z] = proj.project(feat.geometry.coordinates);
      placeTree(world, Math.floor(x), Math.floor(z));
    }
  }

  const proceduralTrees = scatterProceduralTrees(world, worldBounds);

  const { chunks, nonAirVoxels, chunkCount } = world.serialize();
  const payload: CampusChunkMap = {
    originLat: ORIGIN_LAT,
    originLon: ORIGIN_LON,
    voxelScale: VOXEL_SCALE,
    rotationRad: Number(rotationRad.toFixed(6)),
    chunkSize: CHUNK_SIZE,
    chunkHeight: CHUNK_HEIGHT,
    bounds: {
      minCx: worldToChunkCoord(worldBounds.minX),
      maxCx: worldToChunkCoord(worldBounds.maxX),
      minCz: worldToChunkCoord(worldBounds.minZ),
      maxCz: worldToChunkCoord(worldBounds.maxZ),
    },
    chunks,
  };

  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  const json = JSON.stringify(payload);
  writeFileSync(OUTPUT_PATH, json, 'utf-8');

  const sizeKb = (Buffer.byteLength(json, 'utf-8') / 1024).toFixed(1);
  const rotDeg = ((rotationRad * 180) / Math.PI).toFixed(2);
  console.log(
    `Aligned by ${rotDeg} deg | ${buildings.length} buildings, ${roadLines.length} roads, ${archways.length} courtyard archways, ${proceduralTrees} procedural trees`,
  );
  console.log(
    `Wrote ${OUTPUT_PATH} (${sizeKb} KB) — ${chunkCount} chunks, ${nonAirVoxels} non-air voxels`,
  );
}

main();
