'use client';
// AURUM segmented Tabs (controlled). Pass items [{value,label}], value, onChange.
// Set `full` to stretch across the container.
export default function Tabs({ items = [], value, onChange, full = false, className = '', ariaLabel = 'Onglets' }) {
  const cls = ['pp-tabs', full ? 'pp-tabs--full' : '', className].filter(Boolean).join(' ');
  return (
    <div className={cls} role="tablist" aria-label={ariaLabel}>
      {items.map((it) => {
        const active = it.value === value;
        return (
          <button
            key={it.value}
            role="tab"
            type="button"
            aria-selected={active}
            className={`pp-tab ${active ? 'is-active' : ''}`.trim()}
            onClick={() => onChange?.(it.value)}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}
