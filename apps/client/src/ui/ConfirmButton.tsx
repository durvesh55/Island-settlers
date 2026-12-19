import { useEffect, useState, type ReactNode } from 'react';

/** A button that needs a second click. Browsers block window.confirm() when the game is embedded in another site. */
export function ConfirmButton({ className, confirmText, onConfirm, children }: { className?: string; confirmText: string; onConfirm: () => void; children: ReactNode }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [armed]);
  return (
    <button
      className={className}
      onClick={() => {
        setArmed(!armed);
        if (armed) onConfirm();
      }}
    >
      {armed ? confirmText : children}
    </button>
  );
}
