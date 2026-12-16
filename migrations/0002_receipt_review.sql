-- صورة التحويل مبقتش بتفعّل الطلب لوحدها: بتتسجل هنا، والأدمن بيراجعها ويدوس «تم الدفع»
ALTER TABLE orders ADD COLUMN receipt_at INTEGER;
CREATE INDEX idx_orders_review ON orders (status, receipt_at);
