// AURUM StatTile — a labelled metric. tone: gold | mint | plain. Optional `sub` line.
const TONES = { gold: '', mint: 'pp-stat__value--mint', plain: 'pp-stat__value--plain' };

export default function StatTile({ label, value, sub, tone = 'gold', className = '', ...rest }) {
  const valCls = ['pp-stat__value', TONES[tone] || ''].filter(Boolean).join(' ');
  return (
    <div className={`pp-stat ${className}`.trim()} {...rest}>
      {label && <span className="pp-stat__label">{label}</span>}
      <span className={valCls}>{value}</span>
      {sub && <span className="pp-stat__sub">{sub}</span>}
    </div>
  );
}
