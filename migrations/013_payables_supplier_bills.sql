-- AP supplier bills extend the shared document and line records; no AP ledger is introduced.
ALTER TABLE receivables_documents ADD COLUMN payable_account_id TEXT;
ALTER TABLE receivables_document_lines ADD COLUMN expense_account_id TEXT;
