/**
 * Minimal structural interface over Cloudflare KV so pure logic can be
 * unit-tested against an in-memory implementation. A real `KVNamespace`
 * satisfies this shape.
 */
export interface KVStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string }): Promise<{ keys: { name: string }[] }>;
}
