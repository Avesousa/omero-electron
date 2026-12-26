/** Check animado de "salió todo bien" (venta cobrada, caja cerrada). */
export function SuccessCheck({ className = 'size-32' }: { className?: string }) {
  return (
    <svg viewBox="0 0 52 52" className={`anim-pop text-ok ${className}`} aria-hidden>
      <circle cx="26" cy="26" r="25" fill="currentColor" opacity="0.15" />
      <circle cx="26" cy="26" r="20" fill="currentColor" />
      <path
        className="anim-draw"
        d="M16 27 l7 7 l14 -15"
        fill="none"
        stroke="var(--surface)"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
