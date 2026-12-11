-- Expire only unacted AI routing work and publish its settled state to existing mirrors.
WITH expired_approvals AS (
  UPDATE approvals AS queued
  SET status = 'expired', expires_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
  FROM routing_decisions AS decision
  WHERE queued.account_id = decision.account_id
    AND queued.routing_decision_id = decision.id
    AND queued.kind = 'routing' AND queued.status = 'pending'
    AND decision.input_provenance = 'ai' AND decision.status = 'pending_approval'
  RETURNING queued.account_id, queued.id
), expired_decisions AS (
  UPDATE routing_decisions
  SET status = 'expired', updated_at = CURRENT_TIMESTAMP
  WHERE input_provenance = 'ai' AND status = 'pending_approval'
  RETURNING account_id, id
), changes AS (
  SELECT account_id, id, 'approval' AS kind FROM expired_approvals
  UNION ALL
  SELECT account_id, id, 'routing_decision' AS kind FROM expired_decisions
), counts AS (
  SELECT account_id, count(*) AS size FROM changes GROUP BY account_id
), counters AS (
  INSERT INTO account_sync_state (account_id, next_seq)
  SELECT account_id, size + coalesce((
    SELECT max(seq) FROM change_log WHERE change_log.account_id = counts.account_id
  ), 0)
  FROM counts
  ORDER BY account_id
  ON CONFLICT (account_id) DO UPDATE
  SET next_seq = greatest(account_sync_state.next_seq, excluded.next_seq - (
    SELECT size FROM counts WHERE counts.account_id = excluded.account_id
  )) + (SELECT size FROM counts WHERE counts.account_id = excluded.account_id)
  RETURNING account_id, next_seq
)
INSERT INTO change_log (account_id, seq, entity_type, entity_id, op)
SELECT changes.account_id,
  counters.next_seq - counts.size + row_number() OVER (PARTITION BY changes.account_id ORDER BY kind, id),
  kind, id, 'update'
FROM changes
JOIN counts USING (account_id)
JOIN counters USING (account_id);
