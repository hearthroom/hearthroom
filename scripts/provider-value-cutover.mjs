import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// This list is intentionally explicit. OAuth audiences and unrelated source labels have their own contracts.
export const providerValueFields = Object.freeze([
  'account_auth_attempts.provider',
  'account_auth_clients.provider',
  'account_auth_metrics.provider',
  'account_auth_revocations.provider',
  'account_credentials.provider',
  'account_sessions.provider',
  'card_numbers.provider',
  'card_registrations.provider',
  'card_workshop_interest.provider',
  'cards.provider',
  'community_awards.source',
  'draft_transfer_gate_events.provider',
  'hosting_replicas.provider',
  'hosting_transfers.provider',
  'hosting_versions.provider',
  'managed_work_access.provider',
  'member_connections.provider',
  'member_conversation_hides.provider',
  'member_conversations.provider',
  'member_identities.provider',
  'moderation_cases.provider',
  'moderation_compensation.provider',
  'moderation_events.provider',
  'moderation_state.provider',
  'rating_drafts.provider',
  'review_submissions.provider',
  'work_copies.provider',
  'works.source_provider',
  'workshop_appeals.provider',
  'workshop_outbox_cursor.provider',
  'workshop_policies.provider',
  'workshop_review_submissions.provider',
  'workshop_sync_rejections.provider',
  'workshops.provider',
]);

export const providerValueLedger = `
CREATE TABLE IF NOT EXISTS provider_value_batches (
  run_id TEXT NOT NULL,
  batch_id INTEGER NOT NULL,
  field TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  restored INTEGER NOT NULL DEFAULT 0 CHECK(restored IN (0,1)),
  PRIMARY KEY (run_id,batch_id)
);
CREATE TABLE IF NOT EXISTS provider_value_ledger (
  run_id TEXT NOT NULL,
  batch_id INTEGER NOT NULL,
  row_id INTEGER NOT NULL,
  prior_value TEXT NOT NULL,
  next_value TEXT NOT NULL,
  PRIMARY KEY (run_id,batch_id,row_id),
  FOREIGN KEY (run_id,batch_id) REFERENCES provider_value_batches(run_id,batch_id)
);
CREATE TABLE IF NOT EXISTS provider_value_assertions (valid INTEGER NOT NULL CHECK(valid=1));
`;

const quote = value => "'" + value.replaceAll("'", "''") + "'";
const assertSql = predicate => `INSERT INTO provider_value_assertions SELECT (${predicate}); DELETE FROM provider_value_assertions;`;
const maintenanceAssert = assertSql(`EXISTS(SELECT 1 FROM community_settings WHERE key='site_maintenance'
  AND json_extract(value,'$.enabled')=1) AND EXISTS(SELECT 1 FROM community_settings WHERE key='provider_cutover' AND value='true')
  AND NOT EXISTS(SELECT 1 FROM draft_transfer_gate_active)`);
const draftField = 'draft_transfer_gate_events.provider';
const immutable = "CREATE TRIGGER draft_transfer_gate_no_update BEFORE UPDATE ON draft_transfer_gate_events BEGIN SELECT RAISE(ABORT,'draft_transfer_gate_immutable'); END";
const projectionTriggers = Object.freeze([
  'catalog_count_card_change',
  'catalog_count_copy_change',
  'catalog_count_policy_change',
  'community_award_update',
  'excluded_authors_connection_update',
  'excluded_authors_identity_update',
  'moderation_projection',
  'snapshot_community_awards_update',
]);

function fieldSpec(field) {
  if (!providerValueFields.includes(field)) throw new Error('Unknown provider value field');
  const [table,column] = field.split('.').map(name => `"${name}"`);
  return field==='community_awards.source'
    ? {table,column,predicate:`substr(${column},1,9) COLLATE BINARY='lunatalk:'`,next:`'retired:' || substr(${column},10)`}
    : {table,column,predicate:`${column} COLLATE BINARY IN ('harbor','lunatalk')`,next:`CASE ${column} WHEN 'harbor' THEN 'arkolink' ELSE 'retired' END`};
}

export function providerValueCounts() {
  return providerValueFields.map(field=>{
    const {table,predicate}=fieldSpec(field);
    return `SELECT ${quote(field)} AS field,count(*) AS expected FROM ${table} WHERE ${predicate};`;
  }).join('\n');
}

export function providerValueProjectionQuery() {
  return `SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name IN (${projectionTriggers.map(quote).join(',')}) ORDER BY rowid;`;
}

export function providerValueBatch({run, field, expected, mode, id}) {
  const {table,column,predicate,next}=fieldSpec(field);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(run) || !Number.isSafeInteger(id) || id<1 ||
    !Number.isSafeInteger(expected) || expected<0 || !['forward','rollback'].includes(mode)) {
    throw new Error('Invalid provider value batch');
  }
  const where=`run_id=${quote(run)} AND batch_id=${id}`;
  const subset='FROM provider_value_ledger WHERE '+where;
  const current=mode==='forward'?'prior_value':'next_value';
  const target=mode==='forward'?'next_value':'prior_value';
  const draftPrelude=field===draftField?`${assertSql(`EXISTS(SELECT 1 FROM sqlite_schema
    WHERE type='trigger' AND name='draft_transfer_gate_no_update' AND sql=${quote(immutable)})`)}
    DROP TRIGGER draft_transfer_gate_no_update;`:'';
  const draftPostlude=field===draftField?immutable+';':'';
  const mutation=`
    ${draftPrelude}
    UPDATE ${table} SET ${column}=(SELECT ${target} ${subset} AND row_id=${table}.rowid)
      WHERE rowid IN (SELECT row_id ${subset}) AND ${column} COLLATE BINARY=(SELECT ${current} ${subset} AND row_id=${table}.rowid);
    ${assertSql(`changes()=${expected}`)}
    ${draftPostlude}`;
  if(mode==='rollback')return `
    ${maintenanceAssert}
    ${assertSql(`EXISTS(SELECT 1 FROM provider_value_batches WHERE ${where} AND field=${quote(field)}
      AND row_count=${expected} AND restored=0) AND (SELECT count(*) ${subset})=${expected}`)}
    ${mutation}
    UPDATE provider_value_batches SET restored=1 WHERE ${where};
  `;
  return `
    ${maintenanceAssert}
    ${assertSql(`(SELECT count(*) FROM ${table} WHERE ${predicate})=${expected}`)}
    INSERT INTO provider_value_batches (run_id,batch_id,field,row_count) VALUES (${quote(run)},${id},${quote(field)},${expected});
    INSERT INTO provider_value_ledger (run_id,batch_id,row_id,prior_value,next_value)
      SELECT ${quote(run)},${id},rowid,${column},${next} FROM ${table} WHERE ${predicate};
    ${assertSql(`changes()=${expected}`)}
    ${mutation}
  `;
}

export function providerValuePlan(run, batches, mode, triggers) {
  const byField = new Map(batches.map(row=>[row.field,row.expected]));
  if (byField.size!==providerValueFields.length || batches.length!==byField.size) throw new Error('Incomplete provider value plan');
  const exactNames = new Set(triggers.map(trigger=>trigger.name));
  if (triggers.length!==projectionTriggers.length || projectionTriggers.some(name=>!exactNames.has(name)) ||
    triggers.some(trigger=>!new RegExp(`^CREATE TRIGGER (?:")?${trigger.name}(?:"|\\s)`,'i').test(trigger.sql))) {
    throw new Error('Incomplete projection trigger snapshot');
  }
  // Provider identity changes preserve existing projections and queued work.
  // Suspend their recomputation inside the same atomic file, retain admission triggers.
  const drop = triggers.map(({name,sql})=>`${assertSql(`EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=${quote(name)} AND sql=${quote(sql)})`)}
    DROP TRIGGER "${name}";`).join('\n');
  const restore = triggers.map(({sql})=>sql+';').join('\n');
  const sequence=providerValueFields.map((field,index)=>providerValueBatch({run,field,id:index+1,expected:byField.get(field),mode}));
  return [mode==='forward'?providerValueLedger:'',maintenanceAssert,drop,...(mode==='forward'?sequence:sequence.reverse()),restore].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode,run,countsPath,...other] = process.argv.slice(2);
  if (other.length || !['count','projections','forward','rollback'].includes(mode) ||
    (['forward','rollback'].includes(mode) && (!run || !countsPath))) {
    throw new Error('Use count, projections, forward RUN PLAN_JSON, or rollback RUN PLAN_JSON');
  }
  if (mode==='count') process.stdout.write(providerValueCounts());
  else if (mode==='projections') process.stdout.write(providerValueProjectionQuery());
  else {
    const {counts,triggers} = JSON.parse(readFileSync(countsPath,'utf8'));
    process.stdout.write(providerValuePlan(run,counts,mode,triggers));
  }
}
