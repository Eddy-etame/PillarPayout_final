// AURUM Spinner. size: sm | md | lg. tone: gold | mint.
const SIZES = { sm: 'pp-spinner--sm', md: '', lg: 'pp-spinner--lg' };

export default function Spinner({ size = 'md', tone = 'gold', className = '', label = 'Chargement…' }) {
  const cls = ['pp-spinner', SIZES[size] || '', tone === 'mint' ? 'pp-spinner--mint' : '', className]
    .filter(Boolean)
    .join(' ');
  return <span className={cls} role="status" aria-label={label} />;
}
