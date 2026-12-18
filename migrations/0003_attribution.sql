-- بيانات الإعلان اللي الزائر جه بيها (fbclid و fbc و fbp و UTM واللاندينج) + IP والمتصفح وقت الطلب.
-- بتتبعت مع حدث Purchase لميتا لما الأدمن يأكّد الدفع، عشان الشراء يتربط بالضغطة على الإعلان. JSON (src/lib/meta.ts)
ALTER TABLE orders ADD COLUMN attribution TEXT;
