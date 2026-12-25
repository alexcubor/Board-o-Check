export function VisibilityIcon({ hidden }: { hidden: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {hidden ? (
        <path d="M1.5 2l13 12M6.2 4.2A7.4 7.4 0 0 1 8 4c3 0 5.3 2 6.5 4a9.6 9.6 0 0 1-2.2 2.5M9.8 11.8A7.4 7.4 0 0 1 8 12c-3 0-5.3-2-6.5-4A9.6 9.6 0 0 1 3.7 5.5" />
      ) : (
        <>
          <path d="M1.5 8C2.7 6 5 4 8 4s5.3 2 6.5 4C13.3 10 11 12 8 12S2.7 10 1.5 8Z" />
          <circle cx="8" cy="8" r="1.7" />
        </>
      )}
    </svg>
  )
}

export function SoundIcon({ muted }: { muted: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 6h2.5L8 3v10l-3.5-3H2z" />
      <path d={muted ? 'm10.5 6 3.5 4m0-4-3.5 4'
        : 'M10.5 6a3 3 0 0 1 0 4m1.7-5.8a5.4 5.4 0 0 1 0 7.6'} />
    </svg>
  )
}

export function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" fill="none"
      strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="7" width="9" height="7" rx="1.5" />
      <path d={locked ? 'M5 7V5a3 3 0 0 1 6 0v2' : 'M5 7V5a3 3 0 0 1 6 0'} />
    </svg>
  )
}
