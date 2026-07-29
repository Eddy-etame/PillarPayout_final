'use client';
// Client-side app providers mounted once in the root layout.
// Currently: Toasts + SmoothScroll (Lenis) + first-touch acquisition capture.
// Add future global client context here.
import { ToastProvider } from '@/components/ui/Toast';
import SmoothScroll from '@/components/SmoothScroll';
import Attribution from '@/components/Attribution';

export default function Providers({ children }) {
  return (
    <ToastProvider>
      {/* Renders nothing — parks ?utm_* first touch and stamps it server-side once signed in. */}
      <Attribution />
      <SmoothScroll>{children}</SmoothScroll>
    </ToastProvider>
  );
}
