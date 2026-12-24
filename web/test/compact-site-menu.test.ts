import { afterEach, expect, it, vi } from "vitest";
import { computed, createApp, nextTick, type App } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import CompactSiteSections from "../src/components/CompactSiteSections.vue";
import { siteLinksKey } from "../src/lib/site-links";
let app: App, root: HTMLElement;
afterEach(() => { app?.unmount(); root?.remove(); vi.unstubAllGlobals(); });
it.each([[1024, false], [1440, true]])("puts preferences before community and deduplicates destinations; at %ipx the low-frequency groups open=%s", async (width, open) => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity), media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  await router.push("/"); await router.isReady();
  root = document.createElement("div"); document.body.append(root);
  app = createApp(CompactSiteSections).use(createPinia()).use(router).use(i18n);
  app.provide(siteLinksKey, computed(() => ({ repoUrl: "https://example.test/repo", license: "AGPL", discordInvite: "https://discord.test", showDownloadEntry: true, canInstallSite: true, routeLine: { name: "routes.name.3" } })));
  app.mount(root); await nextTick();
  const groups = [...root.querySelectorAll('[data-menu-section]')];
  expect(groups.map(g => g.getAttribute('data-menu-section'))).toEqual(['preferences', 'community', 'developers', 'support', 'legal']);
  expect(root.querySelector('details')?.open).toBe(open);
  // 展開時裡面的連結也要真的顯示，不能只開了空殼
  for (const id of ['issues', 'privacy']) expect(root.querySelector<HTMLElement>(`[data-site-link="${id}"]`)!.closest<HTMLElement>('[data-menu-section]')!.style.display).toBe(open ? '' : 'none');
  const ids = [...root.querySelectorAll('[data-site-link]')].map(el => el.getAttribute('data-site-link'));
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toContain('download'); expect(ids).not.toContain('install');
  expect(root.querySelector('[data-menu-section="community"]')?.querySelectorAll('[data-site-link]').length).toBe(6);
  const routeLink = root.querySelector('[data-menu-section="preferences"] [data-site-link="routes"]');
  expect(routeLink?.textContent).toContain(i18n.global.t("routes.name.3"));
  expect(routeLink?.textContent).not.toContain("sukisuki.chat");
});

it('opens the ordinary pet menu after language without resetting position and brings back a disabled pet',async()=>{
 const {petMenuKey}=await import('../src/lib/site-links');const {petEnabled}=await import('../src/pet/enabled');
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:{template:'<div/>'}}]});await router.push('/');
 const opener=document.createElement('button');document.body.append(opener);const events:Event[]=[];const listen=(e:Event)=>events.push(e);window.addEventListener('suki-menu',listen);
 root=document.createElement('div');document.body.append(root);app=createApp(CompactSiteSections,{opener:()=>opener}).use(createPinia()).use(router).use(i18n);app.provide(petMenuKey,computed(()=>true));app.mount(root);await nextTick();
 const buttons=[...root.querySelectorAll('[data-menu-section="preferences"] button')];expect(buttons[2]?.hasAttribute('data-pet-menu')).toBe(true);
 localStorage.setItem('suki.pet.pos','saved-position');petEnabled.value=true;(buttons[2] as HTMLButtonElement).click();await new Promise(r=>setTimeout(r,10));
 expect(events).toHaveLength(1);expect((events[0] as CustomEvent).detail).toBe(opener);expect(localStorage.getItem('suki.pet.pos')).toBe('saved-position');
 petEnabled.value=false;await nextTick();(buttons[2] as HTMLButtonElement).click();await new Promise(r=>setTimeout(r,10));expect(events).toHaveLength(2);expect(petEnabled.value).toBe(true);expect(localStorage.getItem('suki.pet.pos')).toBe('saved-position');
 window.removeEventListener('suki-menu',listen);opener.remove();localStorage.removeItem('suki.pet.pos');petEnabled.value=true;await nextTick();
});
