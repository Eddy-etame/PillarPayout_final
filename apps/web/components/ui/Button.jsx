'use client';
// AURUM Button. Variants: gold (primary/payout), mint (win/cashout), ghost, danger.
// Sizes: sm | md | lg. Set `block` for full width. Shows a spinner when `loading`.
import Spinner from './Spinner';

const VARIANTS = { gold: 'pp-btn--gold', mint: 'pp-btn--mint', ghost: 'pp-btn--ghost', danger: 'pp-btn--danger' };
const SIZES = { sm: 'pp-btn--sm', md: '', lg: 'pp-btn--lg' };

export default function Button({
  variant = 'gold',
  size = 'md',
  block = false,
  loading = false,
  disabled = false,
  type = 'button',
  className = '',
  children,
  ...rest
}) {
  const cls = [
    'pp-btn',
    VARIANTS[variant] || VARIANTS.gold,
    SIZES[size] || '',
    block ? 'pp-btn--block' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button type={type} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading && <Spinner size="sm" tone={variant === 'mint' ? 'mint' : 'gold'} />}
      {children}
    </button>
  );
}
