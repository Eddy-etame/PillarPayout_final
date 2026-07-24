'use client';
// AURUM select. Pass `options` as [{value,label}] or use children <option>.
import { useId } from 'react';

export default function Select({ label, hint, options, className = '', id, children, ...rest }) {
  const autoId = useId();
  const selectId = id || autoId;
  const cls = ['pp-select', className].filter(Boolean).join(' ');
  return (
    <div className="pp-field">
      {label && (
        <label className="pp-label" htmlFor={selectId}>
          {label}
        </label>
      )}
      <select id={selectId} className={cls} {...rest}>
        {options
          ? options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))
          : children}
      </select>
      {hint && <span className="pp-hint">{hint}</span>}
    </div>
  );
}
