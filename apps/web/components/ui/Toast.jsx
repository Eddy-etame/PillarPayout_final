'use client';
// AURUM Toast system. Wrap the app in <ToastProvider> (done in components/Providers.jsx),
// then call `const toast = useToast()` and `toast.success('Encaissé !')`.
// API: toast.show(msg, {type,duration}) | toast.success | toast.error | toast.info
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

const ToastContext = createContext(null);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idRef = useRef(0);

  const dismiss = useCallback((id) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const show = useCallback(
    (message, { type = 'info', duration = 3200 } = {}) => {
      const id = ++idRef.current;
      setToasts((list) => [...list, { id, message, type }]);
      if (duration > 0) setTimeout(() => dismiss(id), duration);
      return id;
    },
    [dismiss]
  );

  const api = useMemo(
    () => ({
      show,
      dismiss,
      success: (m, o) => show(m, { ...o, type: 'success' }),
      error: (m, o) => show(m, { ...o, type: 'error' }),
      info: (m, o) => show(m, { ...o, type: 'info' }),
    }),
    [show, dismiss]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pp-toast-region" role="region" aria-live="polite" aria-label="Notifications">
        {toasts.map((t) => (
          <div key={t.id} className={`pp-toast pp-toast--${t.type}`}>
            <span className="pp-toast__accent" aria-hidden="true" />
            <span className="pp-toast__msg">{t.message}</span>
            <button type="button" className="pp-toast__x" onClick={() => dismiss(t.id)} aria-label="Fermer">
              ✕
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    // Safe no-op fallback so a screen never crashes if used outside the provider.
    const noop = () => {};
    return { show: noop, dismiss: noop, success: noop, error: noop, info: noop };
  }
  return ctx;
}
