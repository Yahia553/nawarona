// secrets اختيارية لميتا (src/lib/meta.ts). مش في wrangler.jsonc عشان كده بتتعرف هنا
interface Env {
  META_PIXEL_ID?: string;
  META_CAPI_TOKEN?: string;
  META_TEST_CODE?: string;
  META_API_VERSION?: string;
}
