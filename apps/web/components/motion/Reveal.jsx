'use client';
// ============================================================================
// Reveal / CountUp / ScrollProgress — AURUM scroll-motion components
//
// Thin, adaptive wrappers over the Foundation kit (useScrollReveal +
// scroll-reveal.css + useScrollEffect). Nothing here imports three/lenis or
// touches /play — it's CSS-transform + rAF only, so it stays 60fps on low-end
// Android and honours prefers-reduced-motion automatically (the underlying hook
// reveals instantly and the CSS kills the transitions).
//
//   <Reveal as="section" variant="up" delay={80}> … </Reveal>
//   <Reveal variant="stagger"> {items.map((x,i)=> <div style={{'--i':i}}/>)} </Reveal>
//   <CountUp value={7204000} format={formatFCFA} />
//   <ScrollProgress />   // fixed gold top progress line
// ============================================================================

import { useCallback, useRef } from 'react';
import { useScrollReveal, useScrollEffect, pageProgress } from '@/hooks/useScrollReveal';
import { useCountUp, useBarFill } from '@/hooks/useCountUp';
import { formatNumber } from '@/lib/format';

/**
 * Reveal-on-scroll wrapper. `variant`:
 *   undefined -> fade + rise      'up' | 'left' | 'right' | 'scale'
 *   'stagger' -> children cascade (give each direct child style={{'--i': n}})
 */
export function Reveal({
  as: Tag = 'div',
  variant,
  delay = 0,
  once = true,
  threshold = 0.15,
  rootMargin,
  className = '',
  style,
  // Optional second ref onto the same node. The reveal itself owns `ref`, so
  // callers that also need the element — e.g. to write a scroll-driven
  // transform straight to it without re-rendering — pass `elRef`.
  elRef,
  children,
  ...rest
}) {
  const { ref, revealed } = useScrollReveal({ once, threshold, ...(rootMargin ? { rootMargin } : {}) });
  const setRefs = useCallback(
    (node) => {
      ref.current = node;
      if (elRef) elRef.current = node;
    },
    [ref, elRef]
  );
  const base =
    variant === 'stagger'
      ? 'pp-reveal--stagger'
      : `pp-reveal${variant ? ` pp-reveal--${variant}` : ''}`;
  const cls = `${base} ${revealed ? 'is-in' : ''} ${className}`.trim().replace(/\s+/g, ' ');
  const st = delay ? { ...style, transitionDelay: `${delay}ms` } : style;
  return (
    <Tag ref={setRefs} className={cls} style={st} {...rest}>
      {children}
    </Tag>
  );
}

/**
 * A number that counts up the first time it scrolls into view (and re-rolls
 * whenever `value` changes — so async data animates in from its last figure).
 *
 * @param value    numeric target
 * @param format   number -> string (default fr-CM grouping)
 * @param suffix   node rendered after the number (e.g. <i>%</i>)
 * @param prefix   node rendered before the number
 */
export function CountUp({
  value,
  format = formatNumber,
  duration = 1200,
  as: Tag = 'span',
  suffix = null,
  prefix = null,
  threshold = 0.4,
  className = '',
  ...rest
}) {
  const { ref, revealed } = useScrollReveal({ once: true, threshold });
  const n = useCountUp(value, { active: revealed, duration });
  return (
    <Tag ref={ref} className={className} {...rest}>
      {prefix}
      {format(n)}
      {suffix}
    </Tag>
  );
}

/**
 * A progress bar that "fills from zero" the first time it scrolls into view.
 * Use inside .map() callbacks where the useBarFill hook can't be called directly.
 * Renders <track><fill/></track>; pass the CSS-module classes for each.
 */
export function BarFill({
  value,
  trackClass = '',
  fillClass = '',
  as: Track = 'span',
  fillAs: Fill = 'span',
  threshold = 0.3,
  fillStyle,
  ...rest
}) {
  const { ref, width } = useBarFill(value, { threshold });
  return (
    <Track ref={ref} className={trackClass} {...rest}>
      <Fill className={fillClass} style={{ ...fillStyle, width }} />
    </Track>
  );
}

/**
 * Fixed gold scroll-progress line pinned to the top of the viewport.
 *
 * `--p` is written straight to this node from a passive rAF-throttled listener.
 * It used to come from `usePageProgress()`, i.e. React state, which re-rendered
 * this component (and re-created its style object) 60 times a second on every
 * page that shows the bar. A progress rail must cost zero renders.
 */
export function ScrollProgress() {
  const ref = useRef(null);
  useScrollEffect(() => {
    ref.current?.style.setProperty('--p', String(pageProgress()));
  });
  return <div ref={ref} className="pp-scrollbar" aria-hidden="true" />;
}

export default Reveal;
