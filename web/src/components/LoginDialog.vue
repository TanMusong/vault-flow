<template>
  <div class="login-overlay" :class="{ active: visible }" @click.self="onClose">
    <div class="login-modal">
      <div class="login-header">
        <h2>{{ t('login.title') }}</h2>
        <button class="login-close" @click="onClose">&times;</button>
      </div>
      <div class="login-body">
        <div class="login-hint">{{ t('login.expired_hint') }}</div>

        <!-- Cookie + optional QR login (browser-based providers) -->
        <div v-if="cookiesItem" class="field">
          <label>{{ getLocalizedName(cookiesItem.name) }}</label>
          <div v-if="cookiesItem.qrcode && qrState !== 'idle'" class="qr-panel">
            <div v-if="qrState === 'loading'" class="qr-loading">
              <i class="fa-solid fa-spinner fa-spin"></i>
              <span>{{ t('qrcode.loading') }}</span>
            </div>
            <div v-else class="qr-frame">
              <img :src="qrImage" class="qr-img" alt="QR code">
              <div v-if="qrState === 'scanned'" class="qr-scanned">
                <i class="fa-solid fa-check"></i> {{ t('qrcode.scanned') }}
              </div>
            </div>
            <a class="qr-back" @click="cancelQr(true)">{{ t('qrcode.back') }}</a>
          </div>
          <div v-else>
            <div class="cookies-row">
              <textarea v-if="cookiesItem.type === 'textarea'" v-model="loginCookies" rows="3" :placeholder="cookiesItem.placeholder ? getLocalizedName(cookiesItem.placeholder) : ''"></textarea>
              <input v-else type="password" v-model="loginCookies" :placeholder="cookiesItem.placeholder ? getLocalizedName(cookiesItem.placeholder) : ''">
              <button v-if="cookiesItem.qrcode" type="button" class="qr-btn" :title="t('qrcode.login_hint')" @click="startQr({ ...task.config })">
                <i class="fa-solid fa-qrcode"></i>
              </button>
            </div>
            <div v-if="qrError" class="field-error">{{ qrError }}</div>
          </div>
        </div>

        <!-- Credential login (providers without cookie login, e.g. app password) -->
        <template v-else>
          <div v-for="item in credentialItems" :key="item.key" class="field">
            <label>{{ getLocalizedName(item.name) }}</label>
            <input :type="item.password ? 'password' : 'text'" v-model="creds[item.key]" :placeholder="item.placeholder ? getLocalizedName(item.placeholder) : ''">
          </div>
        </template>

        <div v-if="errorMsg" class="field-error">{{ errorMsg }}</div>
      </div>
      <div class="login-footer">
        <button class="btn btn-ghost" @click="onClose">{{ t('btn.cancel') }}</button>
        <button class="btn btn-primary" :disabled="submitting" @click="submit">
          {{ submitting ? t('login.submitting') : t('btn.login') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue';
import { t, getLocale } from '../locales/index';
import { useQrcodeLogin, isCookiesItem } from '../composables/useQrcode';

interface ConfigItem {
  key: string;
  name: string | Record<string, string>;
  type: string;
  placeholder?: string | Record<string, string>;
  password?: boolean;
  qrcode?: boolean;
}

const props = defineProps<{ visible: boolean; task: { id: string; site: string; config: Record<string, unknown> } }>();
const emit = defineEmits<{ close: []; 'logged-in': [task: any] }>();

const providerConfigItems = ref<ConfigItem[]>([]);
const loginCookies = ref('');
const cookiesFromQr = ref(false);
const creds = reactive<Record<string, string>>({});
const submitting = ref(false);
const errorMsg = ref('');

const cookiesItem = computed(() => providerConfigItems.value.find(isCookiesItem) || null);
const credentialItems = computed(() => providerConfigItems.value.filter(i => i.password && !isCookiesItem(i)));

const { qrState, qrImage, qrError, startQr, cancelQr } = useQrcodeLogin({
  getSite: () => props.task?.site || null,
  getTaskId: () => props.task?.id || null,
  onTaskId: () => { /* the session is bound to the existing task id */ },
  onSuccess: (cookies) => {
    if (cookies) loginCookies.value = cookies;
    cookiesFromQr.value = true;
  },
});

function getLocalizedName(name: string | Record<string, string>): string {
  if (typeof name === 'string') return name;
  const locale = getLocale();
  if (name[locale]) return name[locale];
  if (name['zh-CN']) return name['zh-CN'];
  if (name['en-US']) return name['en-US'];
  return Object.values(name)[0] || '';
}

function reset() {
  loginCookies.value = '';
  cookiesFromQr.value = false;
  errorMsg.value = '';
  for (const key of Object.keys(creds)) delete creds[key];
}

function onClose() {
  void cancelQr(true);
  emit('close');
}

async function submit() {
  errorMsg.value = '';
  const body: Record<string, unknown> = {};
  if (cookiesItem.value) {
    if (cookiesFromQr.value) {
      // The QR flow left a live session in the task's BrowserContext — the
      // context is the login state, nothing to write back.
    } else {
      const cookies = loginCookies.value.trim();
      if (!cookies) {
        errorMsg.value = t('login.cookies_required');
        return;
      }
      body.cookies = cookies;
    }
  } else {
    // Only non-empty credential fields override; masked empties stay as-is.
    const config: Record<string, string> = {};
    for (const item of credentialItems.value) {
      const value = (creds[item.key] || '').trim();
      if (value) config[item.key] = value;
    }
    if (Object.keys(config).length > 0) body.config = config;
  }

  submitting.value = true;
  try {
    const res = await fetch(`/api/tasks/${props.task.id}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (data.ok) {
      emit('logged-in', data.task);
      emit('close');
    } else {
      errorMsg.value = data.error || 'Login failed';
    }
  } catch (e) {
    errorMsg.value = (e as Error).message;
  } finally {
    submitting.value = false;
  }
}

watch(() => props.visible, async (v) => {
  if (!v) {
    void cancelQr(false);
    reset();
    return;
  }
  reset();
  try {
    const res = await fetch('/api/providers');
    const providers = await res.json();
    const p = providers.find((x: any) => x.id === props.task.site);
    providerConfigItems.value = p?.config || [];
  } catch {
    providerConfigItems.value = [];
  }
});
</script>

<style scoped>
.login-overlay {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  background: rgba(0,0,0,0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s;
}
.login-overlay.active { opacity: 1; pointer-events: auto; }
.login-modal {
  background: #14171b;
  border-radius: 12px;
  width: 420px;
  max-width: 92vw;
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  box-shadow: 0 8px 32px rgba(0,0,0,0.5);
}
.login-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid #1e2226;
}
.login-header h2 { font-size: 16px; font-weight: 600; color: #fff; }
.login-close { background: none; border: none; color: #666; font-size: 20px; cursor: pointer; }
.login-close:hover { color: #fff; }
.login-body { padding: 16px 20px; overflow-y: auto; }
.login-hint { font-size: 12px; color: #95989e; margin-bottom: 14px; line-height: 1.5; }
.login-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid #1e2226;
}
.field { margin-bottom: 12px; }
.field label { display: block; font-size: 12px; color: #95989e; margin-bottom: 4px; }
.field input,
.field textarea {
  width: 100%;
  padding: 8px 12px;
  background: #0b0d10;
  border: 1px solid #282828;
  border-radius: 8px;
  color: #fff;
  font-size: 13px;
  outline: none;
  font-family: monospace;
}
.field input:focus, .field textarea:focus { border-color: #3175f0; }
.cookies-row { display: flex; gap: 8px; align-items: stretch; }
.cookies-row input, .cookies-row textarea { flex: 1; }
.qr-btn {
  width: 38px; flex-shrink: 0;
  background: #0b0d10; border: 1px solid #282828; border-radius: 8px;
  color: #95989e; cursor: pointer; font-size: 15px;
  display: flex; align-items: center; justify-content: center;
}
.qr-btn:hover { color: #3175f0; border-color: #3175f0; }
.qr-panel { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 8px 0; }
.qr-loading { display: flex; align-items: center; gap: 8px; color: #95989e; font-size: 13px; padding: 16px 0; }
.qr-frame { position: relative; }
.qr-img { width: 178px; height: 178px; border-radius: 8px; background: #fff; }
.qr-scanned {
  position: absolute; inset: 0;
  display: flex; align-items: center; justify-content: center; gap: 6px;
  background: rgba(20,23,27,0.82); color: #4caf50; font-size: 13px;
  border-radius: 8px;
}
.qr-back { font-size: 12px; color: #3175f0; cursor: pointer; }
.qr-back:hover { text-decoration: underline; }
.field-error { color: #f44336; font-size: 12px; margin-top: 8px; }
</style>
