import { computed, inject, onBeforeUnmount, watch, type ComputedRef, type InjectionKey, type Ref } from "vue";
import { footerGroups, footerLegal, footerSupport, type FooterContext } from "./footer-nav";

export const petMenuKey: InjectionKey<ComputedRef<boolean>> = Symbol("pet-menu");
export const siteLinksKey: InjectionKey<ComputedRef<FooterContext>> = Symbol("site-links");
export const boardListEndKey: InjectionKey<Ref<boolean>> = Symbol("board-list-end");
export const boardEndKey: InjectionKey<Ref<boolean>> = Symbol("board-end");
export const headerOverlaysKey: InjectionKey<Set<symbol>> = Symbol("header-overlays");
export const listEndHoldsKey: InjectionKey<Set<symbol>> = Symbol("list-end-holds");
/** A header menu temporarily owns interaction; covered page controls must not take focus. */
export function useHeaderOverlay(open: Ref<boolean>) {
  const overlays = inject(headerOverlaysKey, undefined);
  const id = Symbol();
  watch(open, value => { if (value) overlays?.add(id); else overlays?.delete(id); }, { flush: "sync" });
  onBeforeUnmount(() => overlays?.delete(id));
}
/** A page still loading or showing an error/skeleton is not a readable end of content. */
export function useListEndHold(blocked: Ref<boolean>) {
  const holds = inject(listEndHoldsKey, undefined);
  const id = Symbol();
  watch(blocked, value => { if (value) holds?.add(id); else holds?.delete(id); }, { immediate: true, flush: "sync" });
  onBeforeUnmount(() => holds?.delete(id));
}
export function useSiteLinks() {
  const context = inject(siteLinksKey, computed<FooterContext>(() => ({ repoUrl: "", license: "", discordInvite: null, showDownloadEntry: false, canInstallSite: false, routeLine: null })));
  const groups = computed(() => footerGroups(context.value));
  const legal = computed(() => footerLegal(context.value));
  const links = computed(() => [...groups.value.flatMap(group => group.links), ...legal.value]);
  const support = computed(() => footerSupport(context.value));
  return { context, groups, legal, links, support };
}
