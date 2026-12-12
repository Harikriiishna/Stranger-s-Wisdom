import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.strangerswisdom.app',
  appName: "Stranger's Wisdom",
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    hostname: 'quadratic-symbol-l91ww.web.app',
  },
  android: {
    backgroundColor: '#070B19',
  },
};

export default config;
