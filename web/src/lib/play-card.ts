import { fetchCard, fetchCardPlatforms, fetchReviewDetail } from './api';
import { copies } from './distribution';
import { libraryRequest } from './library';
import { providerFromAlias, type ProviderId } from './provider';
import type { EarlyPlayCard } from './play-early';
import { rememberCard } from './card-memory';
import { fetchOwnedHistory, type HistoryAccessReason, type OwnedHistory } from './owned-history';

/** A 404 from the private resume reads, distinct from a missing public card. */
export class PlayConversationNotFound extends Error {
  constructor() { super('conversation_not_found'); this.name = 'PlayConversationNotFound'; }
}
async function resumeRead<T>(read: Promise<T>): Promise<T> {
  try { return await read; }
  catch (error) {
    if ((error as {status?:unknown})?.status === 404) throw new PlayConversationNotFound();
    throw error;
  }
}

interface PlayCardResolved {
 card: Awaited<ReturnType<typeof fetchCard>> | null; number: string; roleId: string;
 conversationId?: string; resumeConversationId?: string; pointerRoleId?: string; readOnly?: boolean; reason?: HistoryAccessReason; title?: string;
 /** 作者試玩：擁有權已由 copies() 驗過（lib/play-author）。 */
 authorSource?: true;
}

/**
 * Public URLs identify the work; only the selected host's role ID reaches Stage.
 * early：登入確認時就出門的讀卡（lib/play-early），只有一般遊玩會帶；哪一份沒讀到就照原本的方式讀那一份。
 */
export async function resolvePlayCard(id: string, provider: ProviderId, language: string, source = false, review?: { id: string; token: string }, resume?: { id: string; token: string; providerToken?: string; resumeFromRole?: string }, early?: EarlyPlayCard): Promise<PlayCardResolved> {
  if (review) {
    const detail = await fetchReviewDetail(review.id, review.token);
    if (String(detail.card.id) !== id) throw new Error('review_card_mismatch');
    return { card: null, number: String(detail.card.id), roleId: detail.card.roleId };
  }
  // Verify the private pointer and actual Provider ownership before any public read.
  const priorPointer = resume?.resumeFromRole ? `&resumeFromRole=${encodeURIComponent(resume.resumeFromRole)}` : '';
  const previous = resume ? await resumeRead(libraryRequest<{cardNumber:number;provider:ProviderId;roleId:string;pointerRoleId?:string;canResumeExact?:boolean;exactOnly?:boolean}>(
    `conversations/${encodeURIComponent(resume.id)}?provider=${provider}${priorPointer}`, resume.token)) : null;
 let owned: OwnedHistory | null = null;
  if (previous && resume) {
    if ((String(previous.cardNumber) !== id && previous.roleId !== id) || providerFromAlias(previous.provider) !== provider) throw new Error('conversation_card_mismatch');
    try {
      owned = await resumeRead(fetchOwnedHistory(provider, resume.id, resume.providerToken ?? resume.token, true));
    } catch (error) {
      // The Provider can deny the approved replacement without giving the UI a
      // reason. Let the card's public adult/region gate present its usual state.
      if ((error as {status?:unknown})?.status === 403) await fetchCard(id, language, { quiet: true });
      throw error;
    }
    if (owned.conversationId !== resume.id || owned.roleId !== previous.roleId) throw new Error('conversation_card_mismatch');
    if (!owned.canGenerate && (previous.exactOnly || !owned.newSaveRoleId || owned.newSaveRoleId === owned.roleId)) return {card:null,number:String(previous.cardNumber ?? previous.roleId),roleId:owned.roleId,
      conversationId:owned.conversationId,readOnly:true,reason:owned.reason ?? 'unavailable',title:owned.title};
    if (previous.exactOnly) {
      if (!previous.canResumeExact || !owned.canGenerate) throw new Error('card_host_unavailable');
      return {card:null,number:String(previous.cardNumber??previous.roleId),roleId:owned.roleId,
        resumeConversationId:owned.conversationId,pointerRoleId:previous.pointerRoleId ?? previous.roleId};
    }
  }
  const numeric = /^[1-9]\d*$/.test(id);
  const platformRequest = !source && numeric ? early ? early.platforms.then(found => found ?? fetchCardPlatforms(id)) : fetchCardPlatforms(id) : null;
  platformRequest?.catch(() => {});
  let card: Awaited<ReturnType<typeof fetchCard>>;
  try {
    const read = early ? await early.card : null;
    if (read) rememberCard(read);
    card = read ?? await fetchCard(id, language, { quiet: true });
  }
  catch(error) {
    // A playable owned revision can outlive the current share target. Keep the
    // community moderation/sync fence as well as Provider ownership: a generic
    // 404 alone must never revive a locally suspended work.
    if(previous?.canResumeExact===true&&owned?.canGenerate&&(error as {status?:unknown})?.status===404)
      return {card:null,number:String(previous.cardNumber??previous.roleId),roleId:previous.roleId,
        resumeConversationId:owned.conversationId,pointerRoleId:previous.pointerRoleId ?? previous.roleId};
    throw error;
  }
  const number = String(card.num ?? card.id);
  if (!/^[1-9]\d*$/.test(number)) throw new Error('card_number_unavailable');
  if (previous && owned) {
    if (String(previous.cardNumber) !== number || providerFromAlias(previous.provider) !== provider) throw new Error('conversation_card_mismatch');
    // 紀錄記的是當時玩的版本；作者更新後改開目前上架的版本，伺服器開局時會把舊版上的對話接過來，
    // 像遊戲更新一樣接著玩。卡片下架或這個平台暫時不能玩時，才回到紀錄上的版本。
    const current = await (platformRequest && number === id ? platformRequest : fetchCardPlatforms(number)).catch(error => {
      if (owned?.canGenerate && previous.canResumeExact === true && (error as {status?:unknown})?.status === 404) return [];
      throw error;
    });
    const copy = current.find(p => providerFromAlias(p.provider) === provider && p.playable && p.roleId);
    const resumeTarget = { resumeConversationId: owned.conversationId, pointerRoleId: previous.pointerRoleId ?? previous.roleId };
    if (copy) return {card, number, roleId: copy.roleId, ...resumeTarget};
    if (owned.canGenerate)
      return {card, number, roleId:previous.roleId, ...resumeTarget};
    throw new Error('card_host_unavailable');
  }
  // Author playtests use the saved source, not the approved snapshot. This API
  // verifies source ownership before returning any draft copy.
  const platforms = source
    ? (await copies(card.sourceRoleId ?? card.roleId, providerFromAlias(card.provider) ?? card.provider as ProviderId))
      .filter(copy => ['source', 'synced', 'pending', 'published'].includes(copy.status))
      .map(copy => ({ ...copy, playable: true }))
    : platformRequest && number === id ? await platformRequest : await fetchCardPlatforms(number);
  const copy = platforms.find(p => providerFromAlias(p.provider) === provider && p.playable && p.roleId);
  if (!copy?.roleId) throw new Error('card_host_unavailable');
  return source ? { card, number, roleId: copy.roleId, authorSource: true } : { card, number, roleId: copy.roleId };
}
