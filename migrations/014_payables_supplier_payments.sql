-- Customer receipts and supplier payments share the same settlement/allocation records.
ALTER TABLE receivables_receipts ADD COLUMN transaction_kind TEXT NOT NULL DEFAULT 'customer_receipt' CHECK(transaction_kind IN ('customer_receipt','supplier_payment'));
