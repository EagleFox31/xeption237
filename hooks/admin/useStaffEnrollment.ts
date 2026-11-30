import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  STAFF_APP_VERSION,
  defaultStoreSelection,
  enrollmentErrorMessage,
  enrollmentReducer,
  getOrCreateDeviceId,
  initialEnrollmentState,
  isCompleteOtp,
  normalizeCameroonPhone,
} from '../../utils/staffEnrollment';
import {
  EnrollmentError,
  registerStaffDevice,
  requestEnrollmentCode,
  verifyEnrollmentCode,
} from '../../services/staffEnrollmentService';
import { getNativePlatform } from '../../services/nativeBridge';
import { notifyInfo } from '../../utils/notify';
import { useStaffLocale } from '../useStaffLocale';

const newDeviceId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** Identifiant stable de cette installation (créé au premier appel). */
export const getStaffDeviceId = (): string => getOrCreateDeviceId(window.localStorage, newDeviceId);

/**
 * Orchestration de l'enrôlement : état (reducer pur), appels réseau, erreurs
 * affichables. `onFinished` est appelé une fois le tuto terminé ou passé.
 */
export function useStaffEnrollment(onFinished: () => void) {
  const [state, dispatch] = useReducer(enrollmentReducer, initialEnrollmentState);
  const [busy, setBusy] = useState(false);
  const { locale, t } = useStaffLocale();
  // Code d'erreur (pas le texte) : changer de langue retraduit l'erreur affichée.
  const [errorCode, setError] = useState<string | null | undefined>(undefined);
  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null);
  const nameRef = useRef('');

  useEffect(() => {
    if (state.step === 'done') onFinished();
  }, [state.step, onFinished]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (err) {
      setError(err instanceof EnrollmentError ? err.code : null);
    } finally {
      setBusy(false);
    }
  }, []);

  const sendCode = useCallback(
    (name: string, rawPhone: string) => {
      const phone = normalizeCameroonPhone(rawPhone);
      if (!phone) return setError('invalid_phone');
      if (name.trim().length < 2) return setError('invalid_name');
      nameRef.current = name.trim();
      void run(async () => {
        await requestEnrollmentCode(nameRef.current, phone);
        dispatch({ type: 'CODE_SENT', phone, at: Date.now() });
      });
    },
    [run],
  );

  const resendCode = useCallback(() => {
    if (!state.phone) return;
    const phone = state.phone;
    void run(async () => {
      await requestEnrollmentCode(nameRef.current, phone);
      dispatch({ type: 'CODE_SENT', phone, at: Date.now() });
    });
  }, [run, state.phone]);

  const verifyCode = useCallback(
    (code: string) => {
      if (!state.phone || !isCompleteOtp(code)) return setError('invalid_code');
      const phone = state.phone;
      void run(async () => {
        const verified = await verifyEnrollmentCode(phone, code);
        setSelectedStoreId(defaultStoreSelection(verified.storeId, verified.stores));
        dispatch({ type: 'CODE_VERIFIED', ...verified });
      });
    },
    [run, state.phone],
  );

  const confirmStore = useCallback(() => {
    void run(async () => {
      const { storeMismatch } = await registerStaffDevice({
        deviceId: getStaffDeviceId(),
        storeId: selectedStoreId,
        appVersion: STAFF_APP_VERSION,
        platform: getNativePlatform(),
      });
      if (storeMismatch) {
        notifyInfo(t('store.mismatchTitle'), t('store.mismatchBody'));
      }
      dispatch({ type: 'STORE_CONFIRMED' });
    });
  }, [run, selectedStoreId, t]);

  return {
    state,
    busy,
    error: errorCode === undefined ? null : enrollmentErrorMessage(errorCode, locale),
    selectedStoreId,
    setSelectedStoreId,
    finishSplash: useCallback(() => dispatch({ type: 'SPLASH_DONE' }), []),
    changeNumber: useCallback(() => {
      setError(undefined);
      dispatch({ type: 'CHANGE_NUMBER' });
    }, []),
    sendCode,
    resendCode,
    verifyCode,
    confirmStore,
    nextSlide: useCallback(() => dispatch({ type: 'TUTORIAL_NEXT' }), []),
    prevSlide: useCallback(() => dispatch({ type: 'TUTORIAL_PREV' }), []),
    skipTutorial: useCallback(() => dispatch({ type: 'TUTORIAL_SKIP' }), []),
  };
}
