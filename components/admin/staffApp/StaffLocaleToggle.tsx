import React from 'react';
import { adminUi } from '../shared/adminUi';
import { useStaffLocale } from '../../../hooks/useStaffLocale';
import { STAFF_LOCALES } from '../../../utils/staffI18n';

/** Sélecteur FR | EN de l'app staff ; le choix est mémorisé sur l'appareil. */
const StaffLocaleToggle: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { locale, setLocale } = useStaffLocale();
  return (
    <div role="group" aria-label="Langue / Language" className={`inline-flex rounded-full border border-white/15 p-0.5 text-xs ${className}`}>
      {STAFF_LOCALES.map((code) => {
        const active = code === locale;
        return (
          <button
            key={code}
            type="button"
            lang={code}
            aria-pressed={active}
            onClick={() => setLocale(code)}
            className={`rounded-full px-2.5 py-1 font-semibold uppercase ${adminUi.focusRing} ${
              active ? 'bg-xeption-gold text-black' : 'text-white/60'
            }`}
          >
            {code}
          </button>
        );
      })}
    </div>
  );
};

export default StaffLocaleToggle;
