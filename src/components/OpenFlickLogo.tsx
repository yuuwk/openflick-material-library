'use client'

interface LogoProps {
  size?: number
  showText?: boolean
  textClass?: string
  className?: string
}

export function OpenFlickLogo({
  size = 28,
  showText = true,
  textClass = 'text-sm font-bold',
  className = '',
}: LogoProps) {
  return (
    <div className={`flex items-center gap-1.5 select-none ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 100 100"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="shrink-0"
      >
        <rect width="100" height="100" rx="20" fill="#111" />
        <path d="M35 25 L35 75 L75 50 Z" fill="white" opacity="0.95" />
        <rect x="33" y="30" width="6" height="4" rx="1" fill="#111" />
        <rect x="33" y="38" width="6" height="4" rx="1" fill="#111" />
        <rect x="33" y="46" width="6" height="4" rx="1" fill="#111" />
        <rect x="33" y="54" width="6" height="4" rx="1" fill="#111" />
        <rect x="33" y="62" width="6" height="4" rx="1" fill="#111" />
        <circle cx="72" cy="28" r="3" fill="white" opacity="0.8" />
        <circle cx="80" cy="22" r="2" fill="white" opacity="0.6" />
        <circle cx="78" cy="34" r="1.5" fill="white" opacity="0.5" />
      </svg>
      {showText && <span className={`text-foreground ${textClass}`}>OpenFlick</span>}
    </div>
  )
}
