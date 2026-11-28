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
  const [error, setError] = useState<string | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null);
  const nameRef = useRef('');

  useEffect(() => {
    if (state.step === 'done') onFinished();
  }, [state.step, onFinished]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(enrollmentErrorMessage(err instanceof EnrollmentError ? err.code : null));
    } finally {
      setBusy(false);
    }
  }, []);

  const sendCode = useCallback(
    (name: string, rawPhone: string) => {
      const phone = normalizeCameroonPhone(rawPhone);
      if (!phone) return setError(enrollmentErrorMessage('invalid_phone'));
      if (name.trim().length < 2) return setError(enrollmentErrorMessage('invalid_name'));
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
      if (!state.phone || !isCompleteOtp(code)) return setError(enrollmentErrorMessage('invalid_code'));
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
        notifyInfo('Boutique notée', 'La direction verra que vous travaillez dans une autre boutique que prévu.');
      }
      dispatch({ type: 'STORE_CONFIRMED' });
    });
  }, [run, selectedStoreId]);

  return {
    state,
    busy,
    error,
    selectedStoreId,
    setSelectedStoreId,
    finishSplash: useCallback(() => dispatch({ type: 'SPLASH_DONE' }), []),
    changeNumber: useCallback(() => {
      setError(null);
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
