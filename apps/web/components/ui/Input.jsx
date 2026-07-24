'use client';
// AURUM text input with optional label + hint/error. Numbers render mono by default.
import { useId } from 'react';

export default function Input({ label, hint, error, invalid, className = '', id, ...rest }) {
  const autoId = useId();
  const inputId = id || autoId;
  const isInvalid = invalid || !!error;
  const cls = ['pp-input', isInvalid ? 'pp-input--invalid' : '', className].filter(Boolean).join(' ');
  return (
    <div className="pp-field">
      {label && (
        <label className="pp-label" htmlFor={inputId}>
          {label}
        </label>
      )}
      <input
        id={inputId}
        className={cls}
        aria-invalid={isInvalid || undefined}
        aria-describedby={hint || error ? `${inputId}-hint` : undefined}
        {...rest}
      />
      {(error || hint) && (
        <span id={`${inputId}-hint`} className={`pp-hint ${error ? 'pp-hint--error' : ''}`.trim()}>
          {error || hint}
        </span>
      )}
    </div>
  );
}
