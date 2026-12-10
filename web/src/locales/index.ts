import { ref } from 'vue';
import enUS from './en-US';
import zhCN from './zh-CN';
import zhTW from './zh-TW';

// Per-language dictionaries live in ./en-US.ts, ./zh-CN.ts, ./zh-TW.ts.
const messages: Record<string, Record<string, string>> = { 'en-US': enUS, 'zh-CN': zhCN, 'zh-TW': zhTW };

const VALID_LOCALES = new Set(Object.keys(messages));

export const currentLocale = ref(VALID_LOCALES.has(localStorage.getItem('locale') || '') ? localStorage.getItem('locale')! : 'zh-CN');

export function t(key: string, params?: Record<string, string>): string {
  const msgs = messages[currentLocale.value] || messages['en-US'];
  let msg = msgs[key] || key;
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      msg = msg.replace(new RegExp(`\\{${k}\\}`, 'g'), () => v);
    });
  }
  return msg;
}

export function setLocale(locale: string) {
  currentLocale.value = locale;
  localStorage.setItem('locale', locale);
}

export function getLocale(): string {
  return currentLocale.value;
}

/**
 * Resolve a provider/config display name that is either a plain string or a
 * per-locale map. Shared by every surface that renders provider metadata.
 */
export function localizedName(name: string | Record<string, string>): string {
  if (typeof name === 'string') return name;
  const locale = getLocale();
  if (name[locale]) return name[locale];
  if (name['en-US']) return name['en-US'];
  return (Object.values(name)[0] as string) || '';
}

export { messages };
