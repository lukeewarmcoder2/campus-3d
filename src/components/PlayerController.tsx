import { useEffect, useRef, useState, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import {
  PLAYER_EYE_OFFSET,
  computeCameraFollowPosition,
  stepPlayerPhysics,
  type PlayerState,
} from '../voxel/physics.ts';
import type { VoxelWorld } from '../voxel/ChunkMesher.ts';

export interface MobileInputState {
  x: number;
  y: number;
  jump: boolean;
}

interface PlayerControllerProps {
  world: VoxelWorld;
  playerStateRef: RefObject<PlayerState>;
  mobileInputRef: RefObject<MobileInputState>;
  focusTargetRef: RefObject<THREE.Vector3>;
  cameraYawRef: RefObject<number>;
  cameraPitchRef: RefObject<number>;
}

const FOLLOW_DISTANCE = 9;
const MIN_PITCH = 0.18;
const MAX_PITCH = 1.15;
const ORBIT_KEY_SPEED = 1.9;
const DRAG_SENSITIVITY = 0.0065;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isMoveEventFromMobileControls(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.mobile-controls') !== null;
}

interface CharacterParts {
  headGeo: THREE.BoxGeometry;
  hairGeo: THREE.BoxGeometry;
  torsoGeo: THREE.BoxGeometry;
  limbGeo: THREE.BoxGeometry;
  skinMat: THREE.MeshLambertMaterial;
  shirtMat: THREE.MeshLambertMaterial;
  pantsMat: THREE.MeshLambertMaterial;
  hairMat: THREE.MeshLambertMaterial;
}

function createCharacterParts(): CharacterParts {
  return {
    headGeo: new THREE.BoxGeometry(0.46, 0.46, 0.46),
    hairGeo: new THREE.BoxGeometry(0.48, 0.14, 0.48),
    torsoGeo: new THREE.BoxGeometry(0.5, 0.68, 0.28),
    limbGeo: new THREE.BoxGeometry(0.2, 0.68, 0.2),
    skinMat: new THREE.MeshLambertMaterial({ color: '#e5b88f' }),
    shirtMat: new THREE.MeshLambertMaterial({ color: '#2563eb' }),
    pantsMat: new THREE.MeshLambertMaterial({ color: '#334155' }),
    hairMat: new THREE.MeshLambertMaterial({ color: '#292524' }),
  };
}

function disposeCharacterParts(parts: CharacterParts): void {
  parts.headGeo.dispose();
  parts.hairGeo.dispose();
  parts.torsoGeo.dispose();
  parts.limbGeo.dispose();
  parts.skinMat.dispose();
  parts.shirtMat.dispose();
  parts.pantsMat.dispose();
  parts.hairMat.dispose();
}

export function PlayerController({
  world,
  playerStateRef,
  mobileInputRef,
  focusTargetRef,
  cameraYawRef,
  cameraPitchRef,
}: PlayerControllerProps) {
  const { camera, gl } = useThree();
  const groupRef = useRef<THREE.Group | null>(null);
  const leftArmRef = useRef<THREE.Group | null>(null);
  const rightArmRef = useRef<THREE.Group | null>(null);
  const leftLegRef = useRef<THREE.Group | null>(null);
  const rightLegRef = useRef<THREE.Group | null>(null);
  const walkPhaseRef = useRef<number>(0);
  const smoothLookRef = useRef<THREE.Vector3>(new THREE.Vector3());
  const desiredCamRef = useRef<THREE.Vector3>(new THREE.Vector3());
  const cameraInitializedRef = useRef<boolean>(false);
  const keysRef = useRef<Set<string>>(new Set());
  const [parts, setParts] = useState<CharacterParts | null>(null);

  useEffect(() => {
    cameraInitializedRef.current = false;
    const p = playerStateRef.current;
    smoothLookRef.current.set(p.x, p.y + PLAYER_EYE_OFFSET, p.z);
    focusTargetRef.current.set(p.x, p.y, p.z);
  }, [playerStateRef, focusTargetRef]);

  useEffect(() => {
    const created = createCharacterParts();
    setParts(created);
    return () => {
      disposeCharacterParts(created);
      setParts(null);
    };
  }, []);

  useEffect(() => {
    const keys = keysRef.current;
    const dom = gl.domElement;
    let activePointerId: number | null = null;
    let lastPointerX = 0;
    let lastPointerY = 0;

    const handleKeyDown = (e: KeyboardEvent): void => {
      const code = e.code;
      if (
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'Space'
      ) {
        e.preventDefault();
      }
      keys.add(code);
    };

    const handleKeyUp = (e: KeyboardEvent): void => {
      keys.delete(e.code);
    };

    const handleBlur = (): void => {
      keys.clear();
      activePointerId = null;
    };

    const handlePointerDown = (e: PointerEvent): void => {
      if (
        activePointerId !== null ||
        e.target !== dom ||
        isMoveEventFromMobileControls(e.target)
      ) {
        return;
      }
      activePointerId = e.pointerId;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      dom.setPointerCapture?.(e.pointerId);
    };

    const handlePointerMove = (e: PointerEvent): void => {
      if (e.pointerId !== activePointerId) {
        return;
      }
      const dx = e.clientX - lastPointerX;
      const dy = e.clientY - lastPointerY;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      cameraYawRef.current -= dx * DRAG_SENSITIVITY;
      cameraPitchRef.current = clamp(
        cameraPitchRef.current + dy * DRAG_SENSITIVITY,
        MIN_PITCH,
        MAX_PITCH,
      );
    };

    const handlePointerUp = (e: PointerEvent): void => {
      if (e.pointerId !== activePointerId) {
        return;
      }
      activePointerId = null;
      if (dom.hasPointerCapture?.(e.pointerId)) {
        dom.releasePointerCapture(e.pointerId);
      }
    };

    const handleLostPointerCapture = (e: PointerEvent): void => {
      if (e.pointerId === activePointerId) {
        activePointerId = null;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    dom.addEventListener('pointerdown', handlePointerDown);
    dom.addEventListener('pointermove', handlePointerMove);
    dom.addEventListener('pointerup', handlePointerUp);
    dom.addEventListener('pointercancel', handlePointerUp);
    dom.addEventListener('lostpointercapture', handleLostPointerCapture);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
      dom.removeEventListener('pointerdown', handlePointerDown);
      dom.removeEventListener('pointermove', handlePointerMove);
      dom.removeEventListener('pointerup', handlePointerUp);
      dom.removeEventListener('pointercancel', handlePointerUp);
      dom.removeEventListener('lostpointercapture', handleLostPointerCapture);
      keys.clear();
    };
  }, [gl, cameraYawRef, cameraPitchRef]);

  useFrame((_state, delta) => {
    const dt = Math.min(delta, 0.05);
    const keys = keysRef.current;

    if (keys.has('KeyQ')) {
      cameraYawRef.current += ORBIT_KEY_SPEED * dt;
    }
    if (keys.has('KeyE')) {
      cameraYawRef.current -= ORBIT_KEY_SPEED * dt;
    }

    let desktopX = 0;
    let desktopY = 0;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) desktopX -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) desktopX += 1;
    if (keys.has('KeyW') || keys.has('ArrowUp')) desktopY += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) desktopY -= 1;

    const mobile = mobileInputRef.current;
    const player = playerStateRef.current;
    const speed = stepPlayerPhysics(
      world,
      player,
      {
        moveX: clamp(desktopX + mobile.x, -1, 1),
        moveY: clamp(desktopY + mobile.y, -1, 1),
        jump: keys.has('Space') || mobile.jump,
        cameraYaw: cameraYawRef.current,
      },
      dt,
    );

    const group = groupRef.current;
    if (group) {
      group.position.set(player.x, player.y, player.z);
      group.rotation.y = player.yaw;
    }

    if (speed > 0.15 && player.grounded) {
      walkPhaseRef.current += dt * speed * 1.9;
    } else {
      walkPhaseRef.current *= Math.exp(-8 * dt);
    }
    const swing = player.grounded ? Math.sin(walkPhaseRef.current) * 0.55 : 0.35;
    if (leftLegRef.current) leftLegRef.current.rotation.x = swing;
    if (rightLegRef.current) rightLegRef.current.rotation.x = -swing;
    if (leftArmRef.current) leftArmRef.current.rotation.x = -swing * 0.85;
    if (rightArmRef.current) rightArmRef.current.rotation.x = swing * 0.85;

    const pivotX = player.x;
    const pivotY = player.y + PLAYER_EYE_OFFSET;
    const pivotZ = player.z;
    const [cx, cy, cz] = computeCameraFollowPosition(
      world,
      pivotX,
      pivotY,
      pivotZ,
      cameraYawRef.current,
      cameraPitchRef.current,
      FOLLOW_DISTANCE,
    );
    desiredCamRef.current.set(cx, cy, cz);

    if (!cameraInitializedRef.current) {
      camera.position.copy(desiredCamRef.current);
      smoothLookRef.current.set(pivotX, pivotY, pivotZ);
      cameraInitializedRef.current = true;
    } else {
      const alpha = 1 - Math.exp(-12 * dt);
      camera.position.lerp(desiredCamRef.current, alpha);
      smoothLookRef.current.x += (pivotX - smoothLookRef.current.x) * alpha;
      smoothLookRef.current.y += (pivotY - smoothLookRef.current.y) * alpha;
      smoothLookRef.current.z += (pivotZ - smoothLookRef.current.z) * alpha;
    }
    camera.lookAt(smoothLookRef.current);

    focusTargetRef.current.set(player.x, player.y, player.z);
  });

  if (!parts) {
    return null;
  }

  return (
    <group ref={groupRef}>
      <group position={[0, 1.56, 0]}>
        <mesh geometry={parts.headGeo} material={parts.skinMat} />
        <mesh geometry={parts.hairGeo} material={parts.hairMat} position={[0, 0.2, 0]} />
      </group>
      <mesh geometry={parts.torsoGeo} material={parts.shirtMat} position={[0, 1.0, 0]} />
      <group ref={leftArmRef} position={[-0.36, 1.28, 0]}>
        <mesh geometry={parts.limbGeo} material={parts.skinMat} position={[0, -0.3, 0]} />
      </group>
      <group ref={rightArmRef} position={[0.36, 1.28, 0]}>
        <mesh geometry={parts.limbGeo} material={parts.skinMat} position={[0, -0.3, 0]} />
      </group>
      <group ref={leftLegRef} position={[-0.14, 0.68, 0]}>
        <mesh geometry={parts.limbGeo} material={parts.pantsMat} position={[0, -0.34, 0]} />
      </group>
      <group ref={rightLegRef} position={[0.14, 0.68, 0]}>
        <mesh geometry={parts.limbGeo} material={parts.pantsMat} position={[0, -0.34, 0]} />
      </group>
    </group>
  );
}
