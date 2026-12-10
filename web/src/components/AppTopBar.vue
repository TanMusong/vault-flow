<template>
  <div class="top-bar">
    <div class="top-bar-left">
      <button v-if="route.name === 'detail'" class="btn-back" @click="router.push('/tasks')">
        <i class="fa-solid fa-arrow-left"></i>
      </button>
      <div>
        <h1 class="top-bar-title" v-t="pageTitle"></h1>
        <p class="top-bar-desc" v-t="pageDesc"></p>
      </div>
    </div>
    <button v-if="showNewTaskBtn" class="btn btn-primary" @click="emit('new-task')">
      <i class="fa-solid fa-plus"></i>
      <span v-t="'nav.new_task'"></span>
    </button>
    <button v-if="route.name === 'providers'" class="btn btn-primary" @click="emit('add-provider')">
      <i class="fa-solid fa-plus"></i>
      <span v-t="'nav.add_provider'"></span>
    </button>
    <a v-if="route.name === 'about'" href="https://github.com/TanMusong/vault-flow" target="_blank" rel="noopener noreferrer" class="btn btn-primary">
      <i class="fa-brands fa-github"></i>
      <span v-t="'page.source_code'"></span>
    </a>
    <DetailTaskActions />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import DetailTaskActions from './DetailTaskActions.vue';

const emit = defineEmits<{
  'new-task': [];
  'add-provider': [];
}>();

const route = useRoute();
const router = useRouter();

const pageTitle = computed(() => {
  if (route.name === 'tasks') return 'page.tasks';
  if (route.name === 'logs') return 'page.logs';
  if (route.name === 'settings') return 'page.settings';
  if (route.name === 'providers') return 'page.providers';
  if (route.name === 'about') return 'page.about';
  if (route.name === 'detail') return 'page.detail_title';
  return 'page.overview';
});

const pageDesc = computed(() => {
  if (route.name === 'tasks') return 'page.tasks_desc';
  if (route.name === 'logs') return 'page.logs_desc';
  if (route.name === 'settings') return 'page.settings_desc';
  if (route.name === 'providers') return 'page.providers_desc';
  if (route.name === 'about') return 'page.about_desc';
  if (route.name === 'detail') return 'page.detail_desc';
  return 'page.overview_desc';
});

const showNewTaskBtn = computed(() => {
  return route.name === 'overview' || route.name === 'tasks';
});
</script>
