'use client';
// AURUM Modal — mobile-first bottom sheet that centers on larger screens.
// Closes on overlay click, close button, and Escape. Locks body scroll while open.
import { useEffect, useRef } from 'react';
import { useFocusTrap } from './useFocusTrap';

export default function Modal({ open, onClose, title, children, footer, closeLabel = 'Fermer' }) {
  const dialogRef = useRef(null);
  useFocusTrap(dialogRef, open);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="pp-modal-overlay" onClick={onClose} role="presentation">
      <div
        ref={dialogRef}
        className="pp-modal"
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pp-modal__grip" aria-hidden="true" />
        {onClose && (
          <button type="button" className="pp-modal__close" onClick={onClose} aria-label={closeLabel}>
            ✕
          </button>
        )}
        {title && <h2 className="pp-modal__title">{title}</h2>}
        <div className="pp-modal__body">{children}</div>
        {footer && <div className="pp-modal__footer" style={{ marginTop: 20 }}>{footer}</div>}
      </div>
    </div>
  );
}
