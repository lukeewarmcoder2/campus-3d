import { useEffect, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { buildChunkMesh, getChunk, type VoxelWorld } from '../voxel/ChunkMesher.ts';
import { CHUNK_SIZE, chunkKey, worldToChunkCoord } from '../voxel/types.ts';

export const WALK_RENDER_DISTANCE = 5;
export const OVERVIEW_RENDER_DISTANCE = 7;
export const DEFAULT_RENDER_DISTANCE = WALK_RENDER_DISTANCE;
export const SKY_FOG_COLOR = '#9ec5e8';
export const FAR_GROUND_COLOR = '#6fa649';

interface ChunkManagerProps {
  world: VoxelWorld;
  renderDistance?: number;
  focusTargetRef?: RefObject<THREE.Vector3>;
  onStatsChange?: (activeChunks: number, focusCx: number, focusCz: number) => void;
}

function disposeMeshGeometry(mesh: THREE.Mesh): void {
  mesh.geometry.dispose();
}

export function ChunkManager({
  world,
  renderDistance = DEFAULT_RENDER_DISTANCE,
  focusTargetRef,
  onStatsChange,
}: ChunkManagerProps) {
  const { camera, scene } = useThree();
  const groupRef = useRef<THREE.Group | null>(null);
  const loadedRef = useRef<Map<string, THREE.Mesh>>(new Map());
  const emptyRef = useRef<Set<string>>(new Set());
  const lastFocusRef = useRef<{ cx: number; cz: number } | null>(null);
  const fogRef = useRef<THREE.Fog | null>(null);
  const materialRef = useRef<THREE.MeshLambertMaterial | null>(null);

  useEffect(() => {
    const fog = new THREE.Fog(SKY_FOG_COLOR, 70, 150);
    fogRef.current = fog;
    scene.fog = fog;
    return () => {
      if (scene.fog === fog) {
        scene.fog = null;
      }
      fogRef.current = null;
    };
  }, [scene]);

  useEffect(() => {
    const loaded = loadedRef.current;
    const empty = emptyRef.current;
    const group = groupRef.current;
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    materialRef.current = material;
    lastFocusRef.current = null;

    return () => {
      for (const mesh of loaded.values()) {
        group?.remove(mesh);
        disposeMeshGeometry(mesh);
      }
      loaded.clear();
      empty.clear();
      material.dispose();
      materialRef.current = null;
    };
  }, [world, renderDistance]);

  const syncChunksAround = (focusCx: number, focusCz: number): void => {
    const group = groupRef.current;
    const sharedMaterial = materialRef.current;
    if (!group || !sharedMaterial) {
      return;
    }

    const loaded = loadedRef.current;
    const empty = emptyRef.current;
    const radiusSq = renderDistance * renderDistance;
    const desired = new Set<string>();

    for (let dz = -renderDistance; dz <= renderDistance; dz++) {
      for (let dx = -renderDistance; dx <= renderDistance; dx++) {
        if (dx * dx + dz * dz > radiusSq) {
          continue;
        }
        desired.add(chunkKey(focusCx + dx, focusCz + dz));
      }
    }

    for (const [key, mesh] of loaded.entries()) {
      if (!desired.has(key)) {
        group.remove(mesh);
        disposeMeshGeometry(mesh);
        loaded.delete(key);
      }
    }
    for (const key of empty) {
      if (!desired.has(key)) {
        empty.delete(key);
      }
    }

    for (let dz = -renderDistance; dz <= renderDistance; dz++) {
      for (let dx = -renderDistance; dx <= renderDistance; dx++) {
        if (dx * dx + dz * dz > radiusSq) {
          continue;
        }
        const cx = focusCx + dx;
        const cz = focusCz + dz;
        const key = chunkKey(cx, cz);
        if (loaded.has(key) || empty.has(key)) {
          continue;
        }
        if (!getChunk(world, cx, cz)) {
          empty.add(key);
          continue;
        }

        const meshData = buildChunkMesh(world, cx, cz);
        if (meshData.indices.length === 0) {
          empty.add(key);
          continue;
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(meshData.positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(meshData.normals, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(meshData.colors, 3));
        geometry.setIndex(new THREE.BufferAttribute(meshData.indices, 1));
        geometry.computeBoundingSphere();

        const mesh = new THREE.Mesh(geometry, sharedMaterial);
        mesh.name = key;
        mesh.position.set(cx * CHUNK_SIZE, 0, cz * CHUNK_SIZE);
        group.add(mesh);
        loaded.set(key, mesh);
      }
    }

    onStatsChange?.(loaded.size, focusCx, focusCz);
  };

  useFrame(() => {
    const target = focusTargetRef?.current;
    const fx = target ? target.x : camera.position.x;
    const fz = target ? target.z : camera.position.z;
    const focusCx = worldToChunkCoord(Math.floor(fx));
    const focusCz = worldToChunkCoord(Math.floor(fz));

    const prev = lastFocusRef.current;
    if (!prev || prev.cx !== focusCx || prev.cz !== focusCz) {
      lastFocusRef.current = { cx: focusCx, cz: focusCz };
      syncChunksAround(focusCx, focusCz);
    }

    const fog = fogRef.current;
    if (fog) {
      const renderRadius = renderDistance * CHUNK_SIZE;
      const dist = target ? camera.position.distanceTo(target) : 0;
      fog.near = Math.max(renderRadius * 0.65, dist + renderRadius * 0.25);
      fog.far = Math.max(renderRadius * 1.45, dist + renderRadius * 1.25);
    }
  });

  return (
    <>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.05, 0]}>
        <planeGeometry args={[2400, 2400]} />
        <meshLambertMaterial color={FAR_GROUND_COLOR} />
      </mesh>
      <group ref={groupRef} />
    </>
  );
}
