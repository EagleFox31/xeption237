import React, { useEffect } from 'react';
import { SPLASH_DURATION_MS, SPLASH_REDUCED_MOTION_MS } from '../../../utils/staffEnrollment';

type StaffEnrollmentSplashProps = { onDone: () => void };

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/** Écran d'ouverture : le « X » Xeption apparaît, pulse en or, puis cède la place. */
const StaffEnrollmentSplash: React.FC<StaffEnrollmentSplashProps> = ({ onDone }) => {
  useEffect(() => {
    const timer = window.setTimeout(onDone, prefersReducedMotion() ? SPLASH_REDUCED_MOTION_MS : SPLASH_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [onDone]);

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6" aria-label="Xeption Staff">
      <style>{`
        @keyframes xeption-x-in {
          0% { opacity: 0; transform: scale(0.6) rotate(-90deg); filter: drop-shadow(0 0 0 rgba(255,215,0,0)); }
          55% { opacity: 1; transform: scale(1.08) rotate(0deg); filter: drop-shadow(0 0 28px rgba(255,215,0,0.55)); }
          100% { opacity: 1; transform: scale(1); filter: drop-shadow(0 0 12px rgba(255,215,0,0.3)); }
        }
        @keyframes xeption-fade-up { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
      `}</style>
      <img
        src="/brand/xeption-mark.png"
        alt=""
        width={112}
        height={112}
        className="h-28 w-28 object-contain animate-[xeption-x-in_1.1s_cubic-bezier(0.2,0.8,0.2,1)_both] motion-reduce:animate-none"
      />
      <p className="text-xs font-bold uppercase tracking-[0.35em] text-xeption-gold animate-[xeption-fade-up_0.6s_0.6s_ease-out_both] motion-reduce:animate-none">
        Xeption Staff
      </p>
    </div>
  );
};

export default StaffEnrollmentSplash;
