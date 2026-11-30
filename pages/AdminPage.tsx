import React, { useCallback, useEffect, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import AdminPanel from '../components/admin/AdminPanel';
import StaffLogin from '../components/StaffLogin';
import StaffEnrollment from '../components/admin/staffApp/StaffEnrollment';
import { Product } from '../types';
import { registerAdminServiceWorker } from '../utils/registerAdminServiceWorker';
import { isNativeApp, getNativePlatform } from '../services/nativeBridge';
import { registerStaffDevice, sendAppHeartbeat } from '../services/staffEnrollmentService';
import { getStaffDeviceId } from '../hooks/admin/useStaffEnrollment';
import {
    STAFF_APP_VERSION,
    clearEnrolled,
    isEnrolled,
    markEnrolled,
    shouldShowEnrollment,
} from '../utils/staffEnrollment';

interface AdminPageProps {
    isAuthenticated: boolean;
    setIsAuthenticated: (auth: boolean) => void;
    products: Product[];
    onUpdateProducts: (products: Product[]) => void;
}

const AdminPage: React.FC<AdminPageProps> = ({ isAuthenticated, setIsAuthenticated, products, onUpdateProducts }) => {
    const [isNative] = useState(() => isNativeApp());
    const [enrolled, setEnrolled] = useState(() => isNative && isEnrolled(window.localStorage));
    const [classicLogin, setClassicLogin] = useState(false);

    useEffect(() => {
        if (isAuthenticated) void registerAdminServiceWorker();
    }, [isAuthenticated]);

    // App native déjà enrôlée : signale l'activité ; appareil retiré ou inconnu → nouvel enrôlement.
    useEffect(() => {
        if (!isNative || !enrolled || !isAuthenticated) return;
        void sendAppHeartbeat(getStaffDeviceId(), STAFF_APP_VERSION).then((known) => {
            if (known) return;
            clearEnrolled(window.localStorage);
            setEnrolled(false);
        });
    }, [isNative, enrolled, isAuthenticated]);

    const finishEnrollment = useCallback(() => {
        markEnrolled(window.localStorage);
        setEnrolled(true);
    }, []);

    // Connexion classique dans l'app : l'appareil est enregistré sans boutique (au mieux).
    const onClassicLogin = useCallback(() => {
        setIsAuthenticated(true);
        if (!isNative) return;
        void registerStaffDevice({
            deviceId: getStaffDeviceId(),
            storeId: null,
            appVersion: STAFF_APP_VERSION,
            platform: getNativePlatform(),
        })
            .then(finishEnrollment)
            .catch((error: unknown) => console.warn('registerStaffDevice (connexion classique):', error));
    }, [isNative, setIsAuthenticated, finishEnrollment]);

    const enrolling = !classicLogin && shouldShowEnrollment({ isNative, enrolled, hasSession: isAuthenticated });

    return (
        <>
            <Helmet>
                <title>Staff Portal | Xeption</title>
                <meta name="robots" content="noindex" />
            </Helmet>

            {enrolling ? (
                <StaffEnrollment onFinished={finishEnrollment} onUseClassicLogin={() => setClassicLogin(true)} />
            ) : isAuthenticated ? (
                <AdminPanel
                    products={products}
                    onUpdateProducts={onUpdateProducts}
                />
            ) : (
                <StaffLogin mode="erp" onLogin={onClassicLogin} />
            )}
        </>
    );
};

export default AdminPage;
