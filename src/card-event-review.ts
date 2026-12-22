import { evaluateRating } from "../shared/content-rating";
import { assertAuthorSubmissionRating, authorRatingState } from "./author-rating";
import { adoptRetiredWork } from "./card-sync";
import { hostGateway } from "./hosting";
import { reviewEnabled, type ProviderId } from "./providers";
import { needsFirstRegistration, openPack, weeklyLimitAt, weeklyUsageForMember } from "./quota";
import { applyRatingFloor } from "./rating-correction";
import { resetQueueCountsMemo } from "./review";
import { scheduledFailureKind } from "./scheduled-failure";
import { assertNormalMember } from "./test-accounts";
import { HttpError, type Env } from "./types";
import { CREATION_METHOD } from "./upstream";
import { refreshWorkAccess } from "./work-refresh";
import { registerPrivateDraft } from "./work-share-registration";
import { enrollWorkAccess, managedWork, policyOperationId, workPolicyGateway, type WorkOwnerView } from "./work-policy";

/** 趁作者在線確認問卷和私有託管。排程使用 issuer 封存，只暫存管理名單所需的卡名和分級，不留登入憑證或正文。 */
export async function prepareEntryReview(env: Env, provider: ProviderId, member: string, role: string, token: string, owner: WorkOwnerView) {
  const db = env.DB;
  const rating = await authorRatingState(db, member, provider, role);
  let adult: boolean;
  try { adult = evaluateRating(JSON.parse(rating.answers ?? "null")).rating === "R" || rating.ratingLock !== null; }
  catch { throw new HttpError(409, "event_rating_required"); }
  await assertNormalMember(db, member);
  const draft = await hostGateway.read(env, token, role, provider);
  if (draft.creationMethod !== CREATION_METHOD || !draft.authorNumId) throw new HttpError(403, "event_card_invalid");
  if (!owner.managed) {
    await adoptRetiredWork(db, provider, role);
    await db.prepare("INSERT OR IGNORE INTO works VALUES (?,?,?,?,?)").bind(crypto.randomUUID(), member, provider, role, Date.now()).run();
    await enrollWorkAccess(env, { memberId: member, provider, roleId: role, token, access: "private",
      operationId: await policyOperationId("event-enroll:" + provider + ":" + role + ":" + owner.policyRevision), expectedOwnerRevision: owner.policyRevision });
    owner = await workPolicyGateway.owner(env, provider, role, token, true);
  }
  if (!owner.managed || owner.access !== "private" || !owner.epoch) throw new HttpError(409, "visibility_operation_conflict");
  // 私有託管一確認就要有卡片列：少了它，卡片頁打不開，之後的存檔也對不上版號。
  await registerPrivateDraft(db, draft, adult);
  return {
    consent: JSON.stringify({ account: draft.authorNumId, providerRevision: owner.policyRevision, approvalRevision: owner.approvalRevision }),
    preview: JSON.stringify({ names: draft.names, adult }),
  };
}

const RETRY_WINDOW_MS = 30 * 60 * 1000;
const TRANSIENT = new Set(["subrequest_limit", "timeout", "unavailable", "d1_overloaded", "d1_timeout", "d1_reset", "d1_connection"]);

type Due = { event_id: string; provider: ProviderId; source_role_id: string; member_id: string; entered_at: number;
  auto_consent: string; device_hash: string | null; review: string; signup_until: number };

/** 每次只處理少量卡。報名列、封存版本和排隊工作在同一批建立，重複排程不會重複送審。 */
export async function queueEntryReviews(env: Env, now: number) {
  if (!reviewEnabled(env)) return;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT e.*, v.signup_until,
    (SELECT s.status FROM review_submissions s JOIN cards c ON c.id=s.card_id
      WHERE c.provider=e.provider AND c.source_role_id=e.source_role_id AND (s.status IN ('pending','approved') OR s.submitted_at>=e.entered_at)
      ORDER BY s.submitted_at DESC,s.rowid DESC LIMIT 1) AS review
    FROM card_event_entries e JOIN card_events v ON v.id=e.event_id
    WHERE e.state='entered' AND e.auto_status='ready' AND v.state='open' AND v.signup_until<=?
    ORDER BY v.signup_until, e.entered_at LIMIT 10`).bind(now).all<Due>();
  for (const entry of results) {
    const { provider, source_role_id: role, member_id: member, event_id: event, device_hash: device } = entry;
    const finish = (status: string) => db.prepare(`UPDATE card_event_entries SET auto_status=?, auto_consent=NULL, device_hash=NULL
      WHERE event_id=? AND provider=? AND source_role_id=? AND entered_at=? AND state='entered' AND auto_status='ready'`)
      .bind(status, event, provider, role, entry.entered_at).run();
    try {
      if (entry.review && entry.review !== "superseded") { await finish("skipped"); continue; }
      await assertNormalMember(db, member);
      let managed = await managedWork(db, provider, role);
      // 報名後作者可以繼續改稿，每次存檔 Provider 的版號都會前進；封存前先對齊，不然會被當成舊版退掉。
      if (managed?.sync_state === "complete") {
        const { pending } = await refreshWorkAccess(env, 1, [], [managed.work_id]);
        if (pending && now - entry.signup_until < RETRY_WINDOW_MS) continue;
        managed = await managedWork(db, provider, role);
      }
      if (!managed || managed.access !== "private" || managed.restriction !== "none" || managed.sync_state !== "complete") {
        if (managed?.sync_state !== "changing") await finish("failed");
        continue;
      }
      const author = await authorRatingState(db, member, provider, role);
      const rating = evaluateRating(JSON.parse(author.answers ?? "null"));
      await assertAuthorSubmissionRating(db, member, provider, role, rating.rating);
      rating.rating = applyRatingFloor(rating.rating, author.ratingFloor);
      let pack = null;
      if (await needsFirstRegistration(db, provider, role)) {
        const usage = await weeklyUsageForMember(db, member, now, device);
        if (!usage.allOwnWorks.has(provider + ":" + role) && usage.effectiveFreeWorks.size >= await weeklyLimitAt(db, now)) {
          pack = await openPack(db, member);
          if (!pack) { await finish("failed"); continue; }
        }
      }
      const { account, providerRevision, approvalRevision } = JSON.parse(entry.auto_consent);
      // 送出的是最後存的內容，不是報名當下那一版，所以不帶報名時的 providerRevision。
      const consent = JSON.stringify({ policyRevision: providerRevision, approvalRevision, providerEpoch: managed.epoch, initialAccess: "private" });
      const version = crypto.randomUUID();
      const [claim] = await db.batch([
        db.prepare(`UPDATE card_event_entries SET auto_status='queued', auto_version=?, auto_consent=NULL, device_hash=NULL
          WHERE event_id=? AND provider=? AND source_role_id=? AND state='entered' AND auto_status='ready' AND entered_at=?
          AND EXISTS(SELECT 1 FROM card_events WHERE id=? AND state='open' AND signup_until<=?)
          AND NOT EXISTS(SELECT 1 FROM author_card_deletions WHERE member_id=? AND source_role_id=? AND state<>'rejected')
          AND NOT EXISTS(SELECT 1 FROM reviewer_card_deletions WHERE provider=? AND source_role_id=? AND state<>'restored')
          AND NOT EXISTS(SELECT 1 FROM hosting_versions WHERE work_id=? AND state IN ('preparing','cancelling','pending','approved'))
          AND NOT EXISTS(SELECT 1 FROM review_submissions s JOIN cards c ON c.id=s.card_id WHERE c.provider=? AND c.source_role_id=? AND s.status IN ('pending','approved'))`)
          .bind(version, event, provider, role, entry.entered_at, event, now, member, role, provider, role, managed.work_id, provider, role),
        db.prepare(`INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,rating,rating_answers,created_at,visibility_consent)
          SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()>0`)
          .bind(version, managed.work_id, member, version, role, provider, rating.rating, JSON.stringify(rating.answers), entry.signup_until, consent),
        db.prepare(`INSERT INTO hosting_seal_jobs(version_id,work_id,member_id,provider,source_role_id,account_num_id,expected_epoch,
          fandom_json,rating_json,pack_id,device_hash,draft_role_json,state,attempts,next_attempt_at,created_at,updated_at)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,'{}','queued',0,?,?,? WHERE changes()>0`)
          .bind(version, managed.work_id, member, provider, role, account, managed.epoch,
            JSON.stringify({ fandom: "", qid: null, key: "", search: "" }), JSON.stringify(rating), pack, device, now, now, now),
      ]);
      if (!claim.meta.changes) await finish("skipped");
      else resetQueueCountsMemo();
    } catch (err) {
      // 截止後沒有作者能重送：逾時、斷線、過載、上游 5xx 這類暫時錯誤留在 ready，下一分鐘再試。
      // 約束失敗等確定性的 D1 錯誤（d1_other）重試也不會好，跟拒絕、壞資料一樣標失敗，免得每輪佔住名額。
      // 重試只到截止後 RETRY_WINDOW_MS：一直逾時的列排在最前面，不設期限會擠掉後面每一張的送審。
      if (TRANSIENT.has(scheduledFailureKind(err)) && now - entry.signup_until < RETRY_WINDOW_MS) continue;
      await finish("failed");
    }
  }
}
