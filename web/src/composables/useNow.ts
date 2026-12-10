import { ref, onScopeDispose, type Ref } from 'vue';

// One shared ticker for the whole UI — task rows and the detail header all
// read the same `now` instead of each spinning their own interval.
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;
let subscribers = 0;

export function useNow(): Ref<number> {
  subscribers += 1;
  if (!timer) {
    timer = setInterval(() => { now.value = Date.now(); }, 1000);
  }
  onScopeDispose(() => {
    subscribers -= 1;
    if (subscribers <= 0 && timer) {
      clearInterval(timer);
      timer = null;
      subscribers = 0;
    }
  });
  return now;
}
