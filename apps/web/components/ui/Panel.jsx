// AURUM surfaces.
// Panel  = large elevated container (gradient graphite). Use `pad` for inner padding.
// Card   = tighter tile; `glow` for a gold-lit edge, `hover` for interactive lift.
export function Panel({ pad = true, className = '', as: As = 'section', children, ...rest }) {
  const cls = ['pp-panel', pad ? 'pp-panel--pad' : '', className].filter(Boolean).join(' ');
  return (
    <As className={cls} {...rest}>
      {children}
    </As>
  );
}

export function Card({ glow = false, hover = false, className = '', as: As = 'div', children, ...rest }) {
  const cls = ['pp-card', glow ? 'pp-card--glow' : '', hover ? 'pp-card--hover' : '', className]
    .filter(Boolean)
    .join(' ');
  return (
    <As className={cls} {...rest}>
      {children}
    </As>
  );
}

export default Panel;
