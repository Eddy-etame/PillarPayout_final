'use client';
// DEV-ONLY visual harness for Tower3D. Drives the component with exact props
// via query string so the scene can be screenshotted in any state.
//   /play/_t3d?m=8.5&phase=running
//   /play/_t3d?phase=crashed   (collapse animates from mount)
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Suspense } from 'react';

const Tower3D = dynamic(() => import('@/components/Tower3D'), { ssr: false });

function Inner() {
  const q = useSearchParams();
  const m = parseFloat(q.get('m') || '1');
  const phase = q.get('phase') || 'betting';
  // ?wow=1 forces the flagship (high-tier) budget so the full cinematic path can
  // be captured on software-WebGL / integrated-GPU capture machines.
  const wow = q.get('wow') === '1';
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#06070c' }}>
      <div style={{ position: 'absolute', inset: 0 }}>
        <Tower3D multiplier={m} phase={phase} crashPoint={m} forceHigh={wow} />
      </div>
    </div>
  );
}

export default function T3D() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
