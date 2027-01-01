import { useEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react';
import nipplejs from 'nipplejs';
import type { MobileInputState } from './PlayerController.tsx';

interface MobileControlsProps {
  mobileInputRef: RefObject<MobileInputState>;
}

const COARSE_POINTER_QUERY = '(pointer: coarse)';

function useIsCoarsePointer(): boolean {
  const [isCoarse, setIsCoarse] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(COARSE_POINTER_QUERY).matches : false,
  );

  useEffect(() => {
    const mq = window.matchMedia(COARSE_POINTER_QUERY);
    const update = (): void => {
      setIsCoarse(mq.matches);
    };
    update();
    mq.addEventListener('change', update);
    return () => {
      mq.removeEventListener('change', update);
    };
  }, []);

  return isCoarse;
}

function stopPropagation(e: SyntheticEvent): void {
  e.stopPropagation();
}

export function MobileControls({ mobileInputRef }: MobileControlsProps) {
  const isCoarse = useIsCoarsePointer();
  const zoneRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isCoarse) {
      mobileInputRef.current.x = 0;
      mobileInputRef.current.y = 0;
      mobileInputRef.current.jump = false;
      return;
    }

    const zone = zoneRef.current;
    if (!zone) {
      return;
    }

    const manager = nipplejs.create({
      zone,
      mode: 'static',
      position: { left: '50%', top: '50%' },
      color: '#f8fafc',
      size: 100,
    });

    manager.on('move', (evt) => {
      mobileInputRef.current.x = evt.data.vector.x;
      mobileInputRef.current.y = evt.data.vector.y;
    });

    manager.on('end', () => {
      mobileInputRef.current.x = 0;
      mobileInputRef.current.y = 0;
    });

    return () => {
      manager.destroy();
      mobileInputRef.current.x = 0;
      mobileInputRef.current.y = 0;
      mobileInputRef.current.jump = false;
    };
  }, [isCoarse, mobileInputRef]);

  if (!isCoarse) {
    return null;
  }

  const releaseJump = (e: SyntheticEvent): void => {
    e.stopPropagation();
    mobileInputRef.current.jump = false;
  };

  return (
    <div
      className="mobile-controls"
      style={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        zIndex: 20,
      }}
    >
      <div
        ref={zoneRef}
        onPointerDown={stopPropagation}
        onPointerMove={stopPropagation}
        onPointerUp={stopPropagation}
        onPointerCancel={stopPropagation}
        onTouchStart={stopPropagation}
        onTouchMove={stopPropagation}
        style={{
          position: 'fixed',
          left: 24,
          bottom: 'calc(24px + env(safe-area-inset-bottom))',
          width: 120,
          height: 120,
          pointerEvents: 'auto',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
      />

      <button
        type="button"
        aria-label="Jump"
        onPointerDown={(e) => {
          e.stopPropagation();
          mobileInputRef.current.jump = true;
        }}
        onPointerUp={releaseJump}
        onPointerCancel={releaseJump}
        onPointerLeave={releaseJump}
        onTouchStart={stopPropagation}
        onTouchMove={stopPropagation}
        style={{
          position: 'fixed',
          right: 28,
          bottom: 'calc(36px + env(safe-area-inset-bottom))',
          width: 68,
          height: 68,
          borderRadius: '50%',
          border: '2px solid rgba(248, 250, 252, 0.7)',
          background: 'rgba(15, 23, 42, 0.5)',
          color: '#f8fafc',
          fontSize: 13,
          fontWeight: 600,
          letterSpacing: 0.4,
          pointerEvents: 'auto',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTapHighlightColor: 'transparent',
        }}
      >
        JUMP
      </button>
    </div>
  );
}
