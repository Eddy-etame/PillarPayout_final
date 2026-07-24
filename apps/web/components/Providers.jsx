'use client';
// Client-side app providers mounted once in the root layout.
// Currently: Toasts + SmoothScroll (Lenis). Add future global client context here.
import { ToastProvider } from '@/components/ui/Toast';
import SmoothScroll from '@/components/SmoothScroll';

export default function Providers({ children }) {
  return (
    <ToastProvider>
      <SmoothScroll>{children}</SmoothScroll>
    </ToastProvider>
  );
}
