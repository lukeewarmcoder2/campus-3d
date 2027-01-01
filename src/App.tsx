import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  ChunkManager,
  OVERVIEW_RENDER_DISTANCE,
  SKY_FOG_COLOR,
  WALK_RENDER_DISTANCE,
} from './components/ChunkManager.tsx';
import { MobileControls } from './components/MobileControls.tsx';
import {
  PlayerController,
  type MobileInputState,
} from './components/PlayerController.tsx';
import { createVoxelWorld, type VoxelWorld } from './voxel/ChunkMesher.ts';
import { findSafeSpawn, type PlayerState } from './voxel/physics.ts';
import type { CampusChunkMap } from './voxel/types.ts';

type CameraMode = 'walk' | 'overview';

interface HudStats {
  activeChunks: number;
  focusCx: number;
  focusCz: number;
}

interface TopDownOrbitProps {
  targetRef: RefObject<THREE.Vector3>;
  playerStateRef: RefObject<PlayerState>;
}

function TopDownOrbit({ targetRef, playerStateRef }: TopDownOrbitProps) {
  const { camera, gl } = useThree();
  const controlsRef = useRef<OrbitControls | null>(null);

  useEffect(() => {
    const p = playerStateRef.current;
    targetRef.current.set(p.x, 0, p.z);
    camera.position.set(p.x, 90, p.z + 28);

    const controls = new OrbitControls(camera, gl.domElement);
    controls.enableRotate = true;
    controls.enablePan = true;
    controls.enableZoom = true;
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = false;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 12;
    controls.maxDistance = 200;
    controls.target.copy(targetRef.current);
    controls.update();
    controlsRef.current = controls;

    return () => {
      controls.dispose();
      controlsRef.current = null;
    };
  }, [camera, gl, targetRef, playerStateRef]);

  useFrame(() => {
    const controls = controlsRef.current;
    if (!controls) {
      return;
    }
    controls.update();
    targetRef.current.copy(controls.target);
  });

  return null;
}

export default function App() {
  const [world, setWorld] = useState<VoxelWorld | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<CameraMode>('walk');
  const [hud, setHud] = useState<HudStats>({
    activeChunks: 0,
    focusCx: 0,
    focusCz: 0,
  });

  const targetRef = useRef<THREE.Vector3>(new THREE.Vector3(0, 0, 0));
  const playerStateRef = useRef<PlayerState>({
    x: 0.5,
    y: 1,
    z: 0.5,
    vy: 0,
    yaw: 0,
    grounded: true,
  });
  const mobileInputRef = useRef<MobileInputState>({ x: 0, y: 0, jump: false });
  const cameraYawRef = useRef<number>(0);
  const cameraPitchRef = useRef<number>(0.38);

  useEffect(() => {
    const controller = new AbortController();

    fetch('/data/campus_chunks.json', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) {
          throw new Error(`Failed to load campus_chunks.json (${res.status})`);
        }
        return res.json() as Promise<CampusChunkMap>;
      })
      .then((data) => {
        if (controller.signal.aborted) {
          return;
        }
        const voxelWorld = createVoxelWorld(data);
        const spawn = findSafeSpawn(voxelWorld, 0, 0);
        playerStateRef.current = spawn;
        targetRef.current.set(spawn.x, spawn.y, spawn.z);
        setWorld(voxelWorld);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Unknown error loading campus data');
      });

    return () => {
      controller.abort();
    };
  }, []);

  const handleStatsChange = useCallback(
    (activeChunks: number, focusCx: number, focusCz: number) => {
      setHud((prev) =>
        prev.activeChunks === activeChunks &&
        prev.focusCx === focusCx &&
        prev.focusCz === focusCz
          ? prev
          : { activeChunks, focusCx, focusCz },
      );
    },
    [],
  );

  const toggleMode = (): void => {
    setMode((prev) => (prev === 'walk' ? 'overview' : 'walk'));
  };

  const activeRenderDistance =
    mode === 'walk' ? WALK_RENDER_DISTANCE : OVERVIEW_RENDER_DISTANCE;

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100dvh',
        overflow: 'hidden',
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
      }}
    >
      <Canvas
        dpr={[1, 2]}
        camera={{ position: [0, 90, 28], fov: 55, near: 0.25, far: 600 }}
        style={{ width: '100%', height: '100%', touchAction: 'none' }}
      >
        <color attach="background" args={[SKY_FOG_COLOR]} />
        <hemisphereLight args={['#cce4ff', '#566b3a', 0.65]} />
        <directionalLight position={[80, 120, 50]} color="#fff6e0" intensity={1.35} />
        {world && mode === 'walk' ? (
          <PlayerController
            world={world}
            playerStateRef={playerStateRef}
            mobileInputRef={mobileInputRef}
            focusTargetRef={targetRef}
            cameraYawRef={cameraYawRef}
            cameraPitchRef={cameraPitchRef}
          />
        ) : (
          <TopDownOrbit targetRef={targetRef} playerStateRef={playerStateRef} />
        )}
        {world ? (
          <ChunkManager
            world={world}
            renderDistance={activeRenderDistance}
            focusTargetRef={targetRef}
            onStatsChange={handleStatsChange}
          />
        ) : null}
      </Canvas>

      <div
        style={{
          position: 'fixed',
          top: 'calc(12px + env(safe-area-inset-top))',
          left: 12,
          right: 12,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          pointerEvents: 'none',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          zIndex: 10,
        }}
      >
        <div
          style={{
            padding: '6px 10px',
            borderRadius: 6,
            background: 'rgba(15, 23, 42, 0.72)',
            color: '#f8fafc',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: 12,
            lineHeight: 1.4,
            pointerEvents: 'none',
          }}
        >
          {error
            ? `Error: ${error}`
            : world
              ? `Chunks: ${hud.activeChunks}/${world.loadedChunkCount} (r=${activeRenderDistance}) | Focus: (${hud.focusCx}, ${hud.focusCz})`
              : 'Loading campus_chunks.json...'}
        </div>

        {world ? (
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              toggleMode();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              padding: '6px 12px',
              borderRadius: 6,
              border: '1px solid rgba(248, 250, 252, 0.45)',
              background: 'rgba(15, 23, 42, 0.78)',
              color: '#f8fafc',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              pointerEvents: 'auto',
              touchAction: 'manipulation',
            }}
          >
            {mode === 'walk' ? 'Overview' : 'Walk'}
          </button>
        ) : null}
      </div>

      {world && mode === 'walk' ? (
        <MobileControls mobileInputRef={mobileInputRef} />
      ) : null}
    </div>
  );
}
