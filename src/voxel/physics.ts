import { getWorldBlock, type VoxelWorld } from './ChunkMesher.ts';
import { BlockId, CHUNK_HEIGHT } from './types.ts';

export const PLAYER_HALF_WIDTH = 0.3;
export const PLAYER_HEIGHT = 1.8;
export const PLAYER_EYE_OFFSET = 1.4;
export const MOVE_SPEED = 6.5;
export const GRAVITY = -22;
export const JUMP_VELOCITY = 8.2;
export const MAX_FALL_SPEED = -28;
export const MAX_DT = 0.05;
const MAX_SUBSTEP_DIST = 0.4;
const EPS = 1e-4;

export interface PlayerState {
  x: number;
  y: number;
  z: number;
  vy: number;
  yaw: number;
  grounded: boolean;
}

export interface PlayerInput {
  moveX: number;
  moveY: number;
  jump: boolean;
  cameraYaw: number;
}

function isSolid(world: VoxelWorld, wx: number, y: number, wz: number): boolean {
  return getWorldBlock(world, wx, y, wz) !== BlockId.Air;
}

function highestSolidY(world: VoxelWorld, wx: number, wz: number): number {
  for (let y = CHUNK_HEIGHT - 1; y >= 0; y--) {
    if (isSolid(world, wx, y, wz)) {
      return y;
    }
  }
  return -1;
}

function isOpenGroundColumn(world: VoxelWorld, wx: number, wz: number): number | null {
  const topY = highestSolidY(world, wx, wz);
  if (topY < 0 || topY > 1) {
    return null;
  }
  const feetY = topY + 1;
  if (isSolid(world, wx, feetY, wz) || isSolid(world, wx, feetY + 1, wz)) {
    return null;
  }
  if (
    isSolid(world, wx + 1, feetY, wz) ||
    isSolid(world, wx - 1, feetY, wz) ||
    isSolid(world, wx, feetY, wz + 1) ||
    isSolid(world, wx, feetY, wz - 1)
  ) {
    return null;
  }
  return feetY;
}

function computeExteriorMask(
  world: VoxelWorld,
  originX: number,
  originZ: number,
  radius: number,
): Uint8Array {
  const size = radius * 2 + 1;
  const mask = new Uint8Array(size * size);
  const queue: number[] = [];

  const toIdx = (gx: number, gz: number): number => gz * size + gx;
  const isWalkable = (wx: number, wz: number): boolean =>
    isSolid(world, wx, 0, wz) && !isSolid(world, wx, 1, wz) && !isSolid(world, wx, 2, wz);

  const seed = (gx: number, gz: number): void => {
    const idx = toIdx(gx, gz);
    if (mask[idx] === 1) {
      return;
    }
    const wx = originX - radius + gx;
    const wz = originZ - radius + gz;
    if (isWalkable(wx, wz)) {
      mask[idx] = 1;
      queue.push(idx);
    }
  };

  for (let i = 0; i < size; i++) {
    seed(i, 0);
    seed(i, size - 1);
    seed(0, i);
    seed(size - 1, i);
  }

  let head = 0;
  while (head < queue.length) {
    const idx = queue[head++];
    const gx = idx % size;
    const gz = (idx - gx) / size;
    if (gx > 0) seed(gx - 1, gz);
    if (gx + 1 < size) seed(gx + 1, gz);
    if (gz > 0) seed(gx, gz - 1);
    if (gz + 1 < size) seed(gx, gz + 1);
  }

  return mask;
}

function isExteriorOpenColumn(
  world: VoxelWorld,
  exteriorMask: Uint8Array,
  originX: number,
  originZ: number,
  maskRadius: number,
  wx: number,
  wz: number,
): boolean {
  const gx = wx - originX + maskRadius;
  const gz = wz - originZ + maskRadius;
  const size = maskRadius * 2 + 1;
  if (gx < 0 || gx >= size || gz < 0 || gz >= size) {
    return false;
  }
  if (exteriorMask[gz * size + gx] !== 1) {
    return false;
  }
  return isOpenGroundColumn(world, wx, wz) === 1;
}

function isInsideBuildingBBoxSpan(world: VoxelWorld, wx: number, wz: number): boolean {
  // Check whether walls flank this tile on both opposite cardinal sides (courtyard indicator).
  const hasWall = (dx: number, dz: number): boolean => {
    for (let s = 1; s <= 18; s++) {
      if (isSolid(world, wx + dx * s, 2, wz + dz * s)) {
        return true;
      }
    }
    return false;
  };
  const boxedX = hasWall(1, 0) && hasWall(-1, 0);
  const boxedZ = hasWall(0, 1) && hasWall(0, -1);
  return boxedX && boxedZ;
}

export function findSafeSpawn(
  world: VoxelWorld,
  startX: number = 0,
  startZ: number = 0,
  maxRadius: number = 40,
): PlayerState {
  const originX = Math.floor(startX);
  const originZ = Math.floor(startZ);
  const maskRadius = Math.max(maxRadius + 16, 56);
  const exteriorMask = computeExteriorMask(world, originX, originZ, maskRadius);

  const search = (
    requireRoad: boolean,
    avoidCourtyardBox: boolean,
  ): PlayerState | null => {
    for (let r = 0; r <= maxRadius; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (r > 0 && Math.abs(dx) !== r && Math.abs(dz) !== r) {
            continue;
          }
          const wx = originX + dx;
          const wz = originZ + dz;
          if (!isExteriorOpenColumn(world, exteriorMask, originX, originZ, maskRadius, wx, wz)) {
            continue;
          }
          if (requireRoad && getWorldBlock(world, wx, 0, wz) !== BlockId.Road) {
            continue;
          }
          if (avoidCourtyardBox && isInsideBuildingBBoxSpan(world, wx, wz)) {
            continue;
          }
          return {
            x: wx + 0.5,
            y: 1,
            z: wz + 0.5,
            vy: 0,
            yaw: 0,
            grounded: true,
          };
        }
      }
    }
    return null;
  };

  const exteriorRoad = search(true, true);
  if (exteriorRoad) {
    return exteriorRoad;
  }
  const exteriorGrass = search(false, true);
  if (exteriorGrass) {
    return exteriorGrass;
  }
  const anyRoad = search(true, false);
  if (anyRoad) {
    return anyRoad;
  }
  const anyExterior = search(false, false);
  if (anyExterior) {
    return anyExterior;
  }

  // Fallback directly above the highest solid voxel at origin so player never spawns inside a wall.
  const fallbackTop = highestSolidY(world, originX, originZ);
  return {
    x: originX + 0.5,
    y: fallbackTop + 1,
    z: originZ + 0.5,
    vy: 0,
    yaw: 0,
    grounded: true,
  };
}

function resolveAxisX(world: VoxelWorld, state: PlayerState, dx: number): void {
  if (dx === 0) {
    return;
  }
  const nextX = state.x + dx;
  const r = PLAYER_HALF_WIDTH;
  const minY = Math.floor(state.y + EPS);
  const maxY = Math.floor(state.y + PLAYER_HEIGHT - EPS);
  const minZ = Math.floor(state.z - r + EPS);
  const maxZ = Math.floor(state.z + r - EPS);
  const minX = Math.floor(nextX - r);
  const maxX = Math.floor(nextX + r);

  let hitX: number | null = null;
  for (let y = minY; y <= maxY; y++) {
    for (let wz = minZ; wz <= maxZ; wz++) {
      for (let wx = minX; wx <= maxX; wx++) {
        if (!isSolid(world, wx, y, wz)) {
          continue;
        }
        if (dx > 0) {
          hitX = hitX === null ? wx : Math.min(hitX, wx);
        } else {
          hitX = hitX === null ? wx : Math.max(hitX, wx);
        }
      }
    }
  }

  if (hitX === null) {
    state.x = nextX;
  } else if (dx > 0) {
    state.x = hitX - r - EPS;
  } else {
    state.x = hitX + 1 + r + EPS;
  }
}

function resolveAxisZ(world: VoxelWorld, state: PlayerState, dz: number): void {
  if (dz === 0) {
    return;
  }
  const nextZ = state.z + dz;
  const r = PLAYER_HALF_WIDTH;
  const minY = Math.floor(state.y + EPS);
  const maxY = Math.floor(state.y + PLAYER_HEIGHT - EPS);
  const minX = Math.floor(state.x - r + EPS);
  const maxX = Math.floor(state.x + r - EPS);
  const minZ = Math.floor(nextZ - r);
  const maxZ = Math.floor(nextZ + r);

  let hitZ: number | null = null;
  for (let y = minY; y <= maxY; y++) {
    for (let wx = minX; wx <= maxX; wx++) {
      for (let wz = minZ; wz <= maxZ; wz++) {
        if (!isSolid(world, wx, y, wz)) {
          continue;
        }
        if (dz > 0) {
          hitZ = hitZ === null ? wz : Math.min(hitZ, wz);
        } else {
          hitZ = hitZ === null ? wz : Math.max(hitZ, wz);
        }
      }
    }
  }

  if (hitZ === null) {
    state.z = nextZ;
  } else if (dz > 0) {
    state.z = hitZ - r - EPS;
  } else {
    state.z = hitZ + 1 + r + EPS;
  }
}

function resolveAxisY(world: VoxelWorld, state: PlayerState, dy: number): void {
  const nextY = state.y + dy;
  const r = PLAYER_HALF_WIDTH;
  const minX = Math.floor(state.x - r + EPS);
  const maxX = Math.floor(state.x + r - EPS);
  const minZ = Math.floor(state.z - r + EPS);
  const maxZ = Math.floor(state.z + r - EPS);
  const minY = Math.floor(nextY);
  const maxY = Math.floor(nextY + PLAYER_HEIGHT);

  let hitY: number | null = null;
  for (let wx = minX; wx <= maxX; wx++) {
    for (let wz = minZ; wz <= maxZ; wz++) {
      for (let y = minY; y <= maxY; y++) {
        if (!isSolid(world, wx, y, wz)) {
          continue;
        }
        if (dy <= 0) {
          hitY = hitY === null ? y : Math.max(hitY, y);
        } else {
          hitY = hitY === null ? y : Math.min(hitY, y);
        }
      }
    }
  }

  if (hitY === null) {
    state.y = nextY;
    state.grounded = false;
  } else if (dy <= 0) {
    state.y = hitY + 1;
    state.vy = 0;
    state.grounded = true;
  } else {
    state.y = hitY - PLAYER_HEIGHT - EPS;
    state.vy = 0;
    state.grounded = false;
  }
}

function wrapAngleDelta(current: number, target: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

export function stepPlayerPhysics(
  world: VoxelWorld,
  state: PlayerState,
  input: PlayerInput,
  dt: number,
): number {
  const clampedDt = Math.max(0, Math.min(dt, MAX_DT));
  if (clampedDt === 0) {
    return 0;
  }

  // Camera looks toward (-sin(yaw), -cos(yaw)) at yaw = 0 -> -Z.
  const sinY = Math.sin(input.cameraYaw);
  const cosY = Math.cos(input.cameraYaw);
  let wishX = -sinY * input.moveY + cosY * input.moveX;
  let wishZ = -cosY * input.moveY - sinY * input.moveX;

  const wishMag = Math.hypot(wishX, wishZ);
  if (wishMag > 1) {
    wishX /= wishMag;
    wishZ /= wishMag;
  }

  if (wishMag > 0.05) {
    const targetYaw = Math.atan2(wishX, wishZ);
    const turnAlpha = 1 - Math.exp(-14 * clampedDt);
    state.yaw += wrapAngleDelta(state.yaw, targetYaw) * turnAlpha;
  }

  if (input.jump && state.grounded) {
    state.vy = JUMP_VELOCITY;
    state.grounded = false;
  }

  const vx = wishX * MOVE_SPEED;
  const vz = wishZ * MOVE_SPEED;
  const maxVy = Math.max(MAX_FALL_SPEED, state.vy + GRAVITY * clampedDt);
  const maxDisp = Math.max(Math.abs(vx), Math.abs(vz), Math.abs(maxVy)) * clampedDt;
  const subSteps = Math.max(1, Math.ceil(maxDisp / MAX_SUBSTEP_DIST));
  const subDt = clampedDt / subSteps;

  for (let i = 0; i < subSteps; i++) {
    resolveAxisX(world, state, vx * subDt);
    resolveAxisZ(world, state, vz * subDt);
    state.vy = Math.max(MAX_FALL_SPEED, state.vy + GRAVITY * subDt);
    resolveAxisY(world, state, state.vy * subDt);
  }

  return Math.hypot(vx, vz);
}

export function computeCameraFollowPosition(
  world: VoxelWorld,
  pivotX: number,
  pivotY: number,
  pivotZ: number,
  cameraYaw: number,
  cameraPitch: number,
  maxDist: number,
): readonly [number, number, number] {
  const cosPitch = Math.cos(cameraPitch);
  const dirX = Math.sin(cameraYaw) * cosPitch;
  const dirY = Math.sin(cameraPitch);
  const dirZ = Math.cos(cameraYaw) * cosPitch;

  const step = 0.4;
  let safeDist = maxDist;
  for (let d = step; d <= maxDist; d += step) {
    const cx = pivotX + dirX * d;
    const cy = pivotY + dirY * d;
    const cz = pivotZ + dirZ * d;
    if (isSolid(world, Math.floor(cx), Math.floor(cy), Math.floor(cz))) {
      safeDist = Math.max(1.2, d - 0.5);
      break;
    }
  }

  return [pivotX + dirX * safeDist, pivotY + dirY * safeDist, pivotZ + dirZ * safeDist];
}
