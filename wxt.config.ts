import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  srcDir: 'src',
  outDir: '.output',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';
    const isSafari = browser === 'safari';

    const permissions: string[] = ['storage', 'activeTab'];
    if (!isSafari) {
      permissions.push('identity', 'nativeMessaging');
    }

    const manifest: Record<string, unknown> = {
      name: 'Gauge — Bilingual Web Translator',
      short_name: 'Gauge',
      description:
        'Minimalist clean-room bilingual web translator with pluggable auth transports and lossless DOM restoration.',
      default_locale: undefined,
      icons: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        96: 'icon/96.png',
        128: 'icon/128.png',
      },
      permissions,
      host_permissions: [
        'https://*/*',
        'http://localhost/*',
        'http://127.0.0.1/*',
      ],
      commands: {
        'toggle-translation': {
          suggested_key: {
            default: 'Alt+T',
            mac: 'Alt+T',
          },
          description: 'Toggle bilingual translation on the current page',
        },
      },
    };

    if (isFirefox) {
      manifest.browser_specific_settings = {
        gecko: {
          id: 'gauge@open-translator.dev',
          strict_min_version: '128.0',
          data_collection_permissions: {
            required: ['none'],
            optional: ['websiteContent'],
          },
        },
        gecko_android: {
          strict_min_version: '128.0',
        },
      };
    }

    return manifest;
  },
});
