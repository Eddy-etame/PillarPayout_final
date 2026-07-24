// Uses Eddy's real logo (rembg-transparent PNG). Never an SVG recreation.
// Sizes up to 96 CSS px are served from the 17 KB derivative instead of the
// 746 KB full-res master — identical pixels at these sizes, 43x lighter.
export default function PillarMark({ size = 160, className = '' }) {
  const src = size <= 96 ? '/brand/icon-transparent-w96.png' : '/brand/icon-transparent.png';
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt="PillarPayout"
      decoding="async"
      width={size}
      height={size}
      className={className}
      style={{ objectFit: 'contain', display: 'block' }}
    />
  );
}
