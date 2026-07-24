// AURUM Badge / pill. tone: default | gold | mint | crash. Set `dot` for a status dot.
const TONES = { default: '', gold: 'pp-badge--gold', mint: 'pp-badge--mint', crash: 'pp-badge--crash' };

export default function Badge({ tone = 'default', dot = false, className = '', children, ...rest }) {
  const cls = ['pp-badge', TONES[tone] || '', className].filter(Boolean).join(' ');
  return (
    <span className={cls} {...rest}>
      {dot && <span className="pp-badge__dot" />}
      {children}
    </span>
  );
}
