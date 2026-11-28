import type { CapacitorConfig } from '@capacitor/cli';

/**
 * App Android staff : coquille Capacitor autour du build Vite (`dist/`).
 * L'app démarre sur l'ERP (`/admin`) ; la boutique reste accessible par ses liens.
 */
const config: CapacitorConfig = {
  appId: 'shop.xeptionetwork.staff',
  appName: 'Xeption Staff',
  webDir: 'dist',
  server: {
    // Origine https://localhost : cookies/stockage sécurisés, mêmes règles que le web.
    androidScheme: 'https',
    appStartPath: '/admin',
  },
};

export default config;
