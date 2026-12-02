<template>
  <div class="setup-screen">
    <div class="setup-card">
      <img class="setup-logo" src="/icon.png" alt="Vault Flow">
      <div class="setup-brand">
        <span class="setup-brand-vault">Vault</span>
        <span class="setup-brand-flow">Flow</span>
      </div>
      <h1 class="setup-title">{{ t('setup.title') }}</h1>
      <p class="setup-desc">{{ downloadOnly ? t('setup.desc_download_only') : t('setup.desc') }}</p>

      <div class="field" v-if="!fields.dataDir?.fixed">
        <label for="setup-data-dir">{{ t('setup.data_dir') }}</label>
        <input id="setup-data-dir" v-model="dataDir" type="text" :disabled="isLocked('dataDir') || submitting" spellcheck="false">
        <div class="field-hint" v-if="fields.dataDir?.fromEnv">{{ t('setup.env_locked') }}</div>
      </div>
      <div class="field" v-if="!fields.providerDir?.fixed">
        <label for="setup-provider-dir">{{ t('setup.provider_dir') }}</label>
        <input id="setup-provider-dir" v-model="providerDir" type="text" :disabled="isLocked('providerDir') || submitting" spellcheck="false">
        <div class="field-hint" v-if="fields.providerDir?.fromEnv">{{ t('setup.env_locked') }}</div>
      </div>
      <div class="field">
        <label for="setup-download-dir">{{ t('setup.download_dir') }}</label>
        <input id="setup-download-dir" v-model="downloadDir" type="text" :disabled="isLocked('downloadDir') || submitting" spellcheck="false">
        <div class="field-hint" v-if="fields.downloadDir?.fromEnv">{{ t('setup.env_locked') }}</div>
      </div>

      <div class="setup-error" v-if="error">{{ error }}</div>

      <button class="setup-submit" :disabled="submitting" @click="submit">
        {{ submitting ? t('setup.submitting') : t('setup.submit') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { t } from '../locales/index';

interface PathField { value: string; fromEnv: boolean; fixed?: boolean }
interface SetupState {
  required: boolean;
  fields: { dataDir: PathField; providerDir: PathField; downloadDir: PathField };
}

const emit = defineEmits<{ (e: 'submitted'): void }>();

const fields = ref<Partial<SetupState['fields']>>({});
const dataDir = ref('');
const providerDir = ref('');
const downloadDir = ref('');
const submitting = ref(false);
const error = ref('');

// Desktop (install-root) mode: data/provider are pinned to the app directory —
// they are neither editable nor shown; only the download directory is asked.
const downloadOnly = computed(() => Boolean(fields.value.dataDir?.fixed && fields.value.providerDir?.fixed));

function isLocked(key: keyof SetupState['fields']): boolean {
  return Boolean(fields.value[key]?.fromEnv || fields.value[key]?.fixed);
}

onMounted(async () => {
  try {
    const res = await fetch('/api/setup');
    const data = await res.json() as SetupState;
    if (!data.required) {
      emit('submitted');
      return;
    }
    fields.value = data.fields;
    dataDir.value = data.fields.dataDir?.value ?? '';
    providerDir.value = data.fields.providerDir?.value ?? '';
    downloadDir.value = data.fields.downloadDir?.value ?? '';
  } catch {
    error.value = t('setup.load_failed');
  }
});

async function submit() {
  error.value = '';
  submitting.value = true;
  try {
    const res = await fetch('/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataDir: dataDir.value, providerDir: providerDir.value, downloadDir: downloadDir.value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      error.value = (data as { message?: string }).message || t('setup.submit_failed');
      return;
    }
    emit('submitted');
  } catch {
    error.value = t('setup.submit_failed');
  } finally {
    submitting.value = false;
  }
}
</script>

<style scoped>
.setup-screen {
  position: fixed;
  inset: 0;
  background: #0b0d10;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow-y: auto;
  padding: 24px;
}

.setup-card {
  width: 440px;
  max-width: 100%;
  background: #14171a;
  border: 1px solid #16181b;
  border-radius: 12px;
  padding: 32px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.setup-logo {
  width: 56px;
  height: 56px;
  object-fit: contain;
  align-self: center;
}

.setup-brand {
  font-size: 20px;
  font-weight: 600;
  letter-spacing: 0.5px;
  text-align: center;
  margin-bottom: 8px;
}
.setup-brand-vault { color: #fff; }
.setup-brand-flow { color: #3175f0; }

.setup-title {
  font-size: 16px;
  font-weight: 600;
  color: #fff;
  text-align: center;
}

.setup-desc {
  font-size: 12px;
  color: #95989e;
  text-align: center;
  margin: 4px 0 16px;
  line-height: 1.6;
}

.field { margin-bottom: 12px; }
.field label { display: block; font-size: 12px; color: #95989e; margin-bottom: 4px; }
.field input {
  width: 100%;
  padding: 8px 12px;
  background: #0b0d10;
  border: 1px solid #282828;
  border-radius: 8px;
  color: #fff;
  font-size: 13px;
  outline: none;
}
.field input:focus { border-color: #3175f0; }
.field input:disabled { color: #6a6e73; cursor: not-allowed; }
.field-hint { font-size: 11px; color: #6a6e73; margin-top: 4px; }

.setup-error {
  color: #f44336;
  font-size: 12px;
  margin: 4px 0 8px;
  min-height: 16px;
}

.setup-submit {
  margin-top: 8px;
  padding: 10px 16px;
  background: #3175f0;
  border: none;
  border-radius: 8px;
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
.setup-submit:hover { background: #4585ff; }
.setup-submit:disabled { opacity: 0.6; cursor: not-allowed; }
</style>
