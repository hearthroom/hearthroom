<script setup lang="ts">
import {onBeforeUnmount,onMounted,watch} from 'vue';
// closeLabel：多一顆 ×。stay：留到玩家按 × 或呼叫端收起，不倒數。
const props=defineProps<{message:string;actionLabel?:string;busy?:boolean;closeLabel?:string;stay?:boolean}>();
const emit=defineEmits<{action:[];dismiss:[]}>();
let timer:ReturnType<typeof setTimeout>|undefined,remaining=6000,started=0,hover=false,focused=false;
function pause(){if(timer){clearTimeout(timer);timer=undefined;remaining=Math.max(0,remaining-(performance.now()-started));}}
function resume(){if(timer||hover||focused||props.busy||props.stay||document.hidden)return;started=performance.now();timer=setTimeout(()=>{timer=undefined;emit('dismiss');},remaining);}
function pointer(value:boolean){hover=value;if(value)pause();else resume();}
function focus(e:FocusEvent){focused=!!e.relatedTarget&&(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node);if(!focused)resume();}
watch(()=>[props.message,props.actionLabel],()=>{pause();remaining=6000;resume();});
watch(()=>props.busy,busy=>{if(busy)pause();else resume();});
// 分頁在背景時玩家看不到，不倒數
function visibility(){if(document.hidden)pause();else resume();}
onMounted(()=>{document.addEventListener('visibilitychange',visibility);resume();});
onBeforeUnmount(()=>{document.removeEventListener('visibilitychange',visibility);pause();});
</script>
<template><div class="toast action-toast" role="status" @pointerenter="pointer(true)" @pointerleave="pointer(false)" @focusin="focused=true;pause()" @focusout="focus"><span>{{message}}</span><button v-if="actionLabel" class="btn btn--ghost" data-toast-action :disabled="busy" @click="emit('action')">{{actionLabel}}</button><button v-if="closeLabel" class="action-toast__close" type="button" data-toast-close :aria-label="closeLabel" @click="emit('dismiss')"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div></template>
<style scoped>
.action-toast{display:flex;gap:var(--s-3);align-items:center;max-width:calc(100vw - var(--s-6));border-radius:var(--r-lg);white-space:normal;padding:var(--s-2) var(--s-4)}.action-toast span{overflow-wrap:anywhere}.action-toast .btn{flex:none;min-height:44px;color:inherit;text-decoration:underline}.action-toast__close{flex:none;display:grid;place-items:center;width:44px;height:44px;margin-right:calc(-1*var(--s-2));padding:0;border:0;background:none;color:inherit;cursor:pointer}
</style>
