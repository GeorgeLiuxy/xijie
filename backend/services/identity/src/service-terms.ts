import type {PoolClient} from 'pg'

export async function termsReceipts(db: PoolClient, accountId: string) {
  return (await db.query(
    `SELECT d.sha256, d.version, d.locale, d.body,
       r.submitted_at AS "submittedAt", r.confirmed_at AS "confirmedAt"
     FROM account_terms_receipts r JOIN service_terms_documents d ON d.sha256=r.document_sha256
     WHERE r.account_id=$1 ORDER BY r.confirmed_at DESC, d.sha256`, [accountId],
  )).rows
}

// Older integration fixtures and rolling-upgrade data exports predate the catalog.
export async function hasTermsCatalog(db: PoolClient) {
  return (await db.query("SELECT to_regclass('account_terms_receipts') IS NOT NULL AS available")).rows[0].available === true
}
