import {onMounted,readonly,ref} from 'vue';
import {COMMUNITY_API} from './config';
/** Public rollout signal only. Server ownership, actions and CAS remain authoritative. */
export async function readWorkVisibilityCapability():Promise<boolean>{
 try{const response=await fetch(`${COMMUNITY_API}/providers`,{cache:'no-store',signal:AbortSignal.timeout(10000)});if(!response.ok)return false;const body=await response.json();return body?.capabilities?.workVisibility===true;}catch{return false;}
}
const enabled=ref(false),known=ref(false);let loading:Promise<void>|undefined;
export function useWorkVisibilityCapability(){
 onMounted(()=>{loading??=readWorkVisibilityCapability().then(value=>{enabled.value=value;known.value=true;});});
 return readonly(enabled);
}
/** 開關讀回來之前是 false：靠網址直接進某個依賴開關的畫面時，先等它，不要先退回別處 */
export function useWorkVisibilityKnown(){return readonly(known);}
