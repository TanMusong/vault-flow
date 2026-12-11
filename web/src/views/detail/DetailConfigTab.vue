<template>
  <!-- 必须保持单根：父级用 v-show 切换页签，多根组件收不到指令，配置块会常驻显示 -->
  <div class="card">
    <div class="config-list">
      <div class="config-item">
        <span class="config-label">{{ t('task.interval') }}</span>
        <input class="config-input" type="number" v-model.number="editInterval" min="600" step="60">
      </div>
      <template v-if="providerConfigItems.length > 0">
        <template v-for="item in providerConfigItems" :key="item.key">
          <div v-if="item.type === 'text'" class="config-item">
            <span class="config-label">{{ localizedName(item.name) }}</span>
            <input class="config-input" type="text" v-model="providerConfig[item.key]" :readonly="isImmutable(item)" :placeholder="item.placeholder ? localizedName(item.placeholder) : ''">
          </div>
          <div v-else-if="item.type === 'textarea'" class="config-item">
            <span class="config-label">{{ localizedName(item.name) }}</span>
            <textarea class="config-input" v-model="providerConfig[item.key]" rows="4" :readonly="isImmutable(item)" :placeholder="item.placeholder ? localizedName(item.placeholder) : ''"></textarea>
          </div>
          <div v-else-if="item.type === 'number'" class="config-item">
            <span class="config-label">{{ localizedName(item.name) }}</span>
            <input class="config-input" type="number" v-model.number="providerConfig[item.key]" :readonly="isImmutable(item)" :placeholder="item.placeholder ? localizedName(item.placeholder) : ''">
          </div>
          <div v-else-if="item.type === 'select'" class="config-item">
            <span class="config-label">{{ localizedName(item.name) }}</span>
            <select class="config-input" v-model="providerConfig[item.key]" :disabled="isImmutable(item)">
              <option v-for="opt in item.values" :key="opt.key" :value="opt.key">{{ localizedName(opt.name) }}</option>
            </select>
          </div>
          <div v-else-if="item.type === 'checkbox'" class="config-item">
            <span class="config-label">{{ localizedName(item.name) }}</span>
            <div class="toggle-row" @click="!isImmutable(item) && (providerConfig[item.key] = !providerConfig[item.key])">
              <div class="toggle-switch" :class="{ on: providerConfig[item.key] }">
                <div class="toggle-thumb"></div>
              </div>
            </div>
          </div>
          <template v-if="item.type === 'checkbox' && item.on && providerConfig[item.key]">
            <div v-for="sub in item.on" :key="sub.key" class="config-item config-sub">
              <span class="config-label">{{ localizedName(sub.name) }}</span>
              <template v-if="sub.type === 'text'"><input class="config-input" type="text" v-model="providerConfig[sub.key]" :readonly="isImmutable(sub)"></template>
              <template v-else-if="sub.type === 'number'"><input class="config-input" type="number" v-model.number="providerConfig[sub.key]" :readonly="isImmutable(sub)"></template>
              <template v-else-if="sub.type === 'select'">
                <select class="config-input" v-model="providerConfig[sub.key]" :disabled="isImmutable(sub)">
                  <option v-for="opt in sub.values" :key="opt.key" :value="opt.key">{{ localizedName(opt.name) }}</option>
                </select>
              </template>
              <template v-else-if="sub.type === 'checkbox'">
                <div class="toggle-row" @click="!isImmutable(sub) && (providerConfig[sub.key] = !providerConfig[sub.key])">
                  <div class="toggle-switch" :class="{ on: providerConfig[sub.key] }"><div class="toggle-thumb"></div></div>
                </div>
              </template>
            </div>
          </template>
          <template v-if="item.type === 'checkbox' && item.off && !providerConfig[item.key]">
            <div v-for="sub in item.off" :key="sub.key" class="config-item config-sub">
              <span class="config-label">{{ localizedName(sub.name) }}</span>
              <template v-if="sub.type === 'text'"><input class="config-input" type="text" v-model="providerConfig[sub.key]" :readonly="isImmutable(sub)"></template>
              <template v-else-if="sub.type === 'number'"><input class="config-input" type="number" v-model.number="providerConfig[sub.key]" :readonly="isImmutable(sub)"></template>
              <template v-else-if="sub.type === 'select'">
                <select class="config-input" v-model="providerConfig[sub.key]" :disabled="isImmutable(sub)">
                  <option v-for="opt in sub.values" :key="opt.key" :value="opt.key">{{ localizedName(opt.name) }}</option>
                </select>
              </template>
              <template v-else-if="sub.type === 'checkbox'">
                <div class="toggle-row" @click="!isImmutable(sub) && (providerConfig[sub.key] = !providerConfig[sub.key])">
                  <div class="toggle-switch" :class="{ on: providerConfig[sub.key] }"><div class="toggle-thumb"></div></div>
                </div>
              </template>
            </div>
          </template>
        </template>
      </template>
      <div v-else class="empty-downloads" v-t="'modal.no_config'"></div>
    </div>
    <div class="config-actions">
      <button v-if="configDirty" class="btn btn-primary" @click="saveConfig"><i class="fa-solid fa-check"></i> {{ t('btn.save') }}</button>
      <button class="btn btn-danger" @click="deleteTask"><i class="fa-solid fa-trash"></i> {{ t('btn.delete') }}</button>
    </div>

    <ConfirmDialog
      :visible="showConfirm"
      :message="t('btn.delete') + '?'"
      @confirm="doConfirm"
      @cancel="cancelConfirm"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { t, localizedName } from '../../locales/index';
import ConfirmDialog from '../../components/ConfirmDialog.vue';

const props = defineProps<{
  task: any;
  provider: any;
}>();

const route = useRoute();
const router = useRouter();

const providerConfig = reactive<Record<string, any>>({});
const providerConfigSnapshot = ref<Record<string, any>>({});
const editInterval = ref(1800);
const editIntervalSnapshot = ref(1800);

interface ConfigItem {
  key: string;
  name: string | Record<string, string>;
  type: string;
  placeholder?: string | Record<string, string>;
  default?: any;
  immutable?: boolean;
  password?: boolean;
  qrcode?: boolean;
  values?: { key: string; name: string | Record<string, string> }[];
  on?: ConfigItem[];
  off?: ConfigItem[];
}

const providerConfigItems = computed<ConfigItem[]>(() => {
  const items = (props.provider?.config as ConfigItem[]) || [];
  // Cookies are login state (managed by the "登录" dialog), not task config.
  return items.filter(item => item.type !== 'cookies' && item.key !== 'cookies');
});

function isImmutable(item: ConfigItem): boolean {
  return item.immutable === true;
}

const configDirty = computed(() => {
  if (editInterval.value !== editIntervalSnapshot.value) return true;
  for (const item of providerConfigItems.value) {
    if (isImmutable(item)) continue;
    if (providerConfig[item.key] !== providerConfigSnapshot.value[item.key]) return true;
  }
  return false;
});

function initProviderConfig(data: Record<string, any>) {
  editInterval.value = props.task?.interval || 1800;
  editIntervalSnapshot.value = editInterval.value;
  Object.keys(providerConfig).forEach(key => delete providerConfig[key]);
  for (const item of providerConfigItems.value) {
    if ((item as any).password || item.type === 'cookies') {
      providerConfig[item.key] = '';
    } else if (data[item.key] !== undefined) {
      providerConfig[item.key] = data[item.key];
    } else if (item.default !== undefined) {
      providerConfig[item.key] = item.default;
    } else if (item.type === 'checkbox') {
      providerConfig[item.key] = false;
    } else if (item.type === 'number') {
      providerConfig[item.key] = 0;
    } else {
      providerConfig[item.key] = '';
    }
    if (item.on) {
      for (const sub of item.on) {
        if (data[sub.key] !== undefined) providerConfig[sub.key] = data[sub.key];
        else if (sub.default !== undefined) providerConfig[sub.key] = sub.default;
        else if (sub.type === 'checkbox') providerConfig[sub.key] = false;
        else if (sub.type === 'number') providerConfig[sub.key] = 0;
        else providerConfig[sub.key] = '';
      }
    }
    if (item.off) {
      for (const sub of item.off) {
        if (data[sub.key] !== undefined) providerConfig[sub.key] = data[sub.key];
        else if (sub.default !== undefined) providerConfig[sub.key] = sub.default;
        else if (sub.type === 'checkbox') providerConfig[sub.key] = false;
        else if (sub.type === 'number') providerConfig[sub.key] = 0;
        else providerConfig[sub.key] = '';
      }
    }
  }
  providerConfigSnapshot.value = { ...providerConfig };
}

// Every task reload re-seeds the form — same as the old loadTask hook.
// Task and provider are watched together: the parent fills providerMap after
// the task, and the config items come from the provider manifest.
watch(() => [props.task, props.provider] as const, ([task]) => {
  if (task?.config) initProviderConfig(task.config);
}, { immediate: true });

async function saveConfig() {
  const id = route.params.id as string;
  const immutableKeys = new Set(providerConfigItems.value.filter(isImmutable).map(item => item.key));
  const configToSave: Record<string, any> = {};
  for (const key of Object.keys(providerConfig)) {
    if (!immutableKeys.has(key)) configToSave[key] = providerConfig[key];
  }
  const body: Record<string, any> = { config: configToSave };
  if (editInterval.value !== editIntervalSnapshot.value) {
    body.interval = editInterval.value;
  }
  try {
    const res = await fetch(`/api/tasks/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      providerConfigSnapshot.value = { ...providerConfig };
      editIntervalSnapshot.value = editInterval.value;
    }
  } catch (e) {}
}

const showConfirm = ref(false);
const confirmAction = ref<any>(null);
function openConfirm(action: () => void) { confirmAction.value = action; showConfirm.value = true; }
function doConfirm() { showConfirm.value = false; confirmAction.value?.(); confirmAction.value = null; }
function cancelConfirm() { showConfirm.value = false; confirmAction.value = null; }

async function deleteTask() {
  openConfirm(async () => {
    const id = route.params.id as string;
    try {
      await fetch(`/api/tasks/${id}`, { method: 'DELETE' });
      router.push('/tasks');
    } catch (e) {}
  });
}
</script>
