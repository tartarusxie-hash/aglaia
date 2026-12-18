// 小型 R2 内存替身：保留对象字节、Content-Type 与删除状态。
export class MockR2 {
  constructor() { this.objects = new Map(); }

  async put(key, body, options = {}) {
    let bytes;
    if (body instanceof Uint8Array) bytes = new Uint8Array(body);
    else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body.slice(0));
    else if (typeof body === "string") bytes = new TextEncoder().encode(body);
    else bytes = new Uint8Array(await new Response(body).arrayBuffer());
    this.objects.set(key, { bytes, contentType: options.httpMetadata?.contentType || "application/octet-stream", etag: `etag-${key}` });
    return { key };
  }

  async get(key) {
    const object = this.objects.get(key);
    if (!object) return null;
    const copy = new Uint8Array(object.bytes);
    return {
      key,
      body: new Response(copy).body,
      etag: object.etag,
      httpMetadata: { contentType: object.contentType },
      async arrayBuffer() { return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength); },
      async text() { return new TextDecoder().decode(copy); },
    };
  }

  async delete(key) { this.objects.delete(key); }
}
