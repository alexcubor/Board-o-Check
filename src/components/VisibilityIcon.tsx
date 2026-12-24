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
