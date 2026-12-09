export const MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024; // 1 MiB Chrome Native Messaging ceiling

/**
 * Encodes any JSON-serializable payload into Chrome/Firefox Native Messaging
 * 4-byte little-endian uint32 length-prefixed UTF-8 frame.
 */
export function encodeNativeMessage(payload: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  if (json.byteLength > MAX_NATIVE_MESSAGE_BYTES) {
    throw new RangeError(
      `Native message exceeds ${MAX_NATIVE_MESSAGE_BYTES} bytes (${json.byteLength} bytes)`
    );
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(json.byteLength, 0);
  return Buffer.concat([header, json]);
}

/**
 * Stateful streaming decoder for 4-byte little-endian length-prefixed JSON frames.
 * Handles arbitrary chunk splits and multiple messages per chunk.
 */
export class NativeMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly maxMessageBytes: number;

  constructor(maxMessageBytes = MAX_NATIVE_MESSAGE_BYTES) {
    this.maxMessageBytes = maxMessageBytes;
  }

  push(chunk: Buffer): unknown[] {
    if (chunk.length === 0) return [];
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];

    while (this.buffer.length >= 4) {
      const msgLength = this.buffer.readUInt32LE(0);
      if (msgLength === 0) {
        this.buffer = this.buffer.subarray(4);
        continue;
      }
      if (msgLength > this.maxMessageBytes) {
        this.buffer = Buffer.alloc(0);
        throw new RangeError(
          `Incoming native frame length ${msgLength} exceeds maximum ${this.maxMessageBytes}`
        );
      }
      if (this.buffer.length < 4 + msgLength) {
        break; // Wait for more bytes
      }

      const body = this.buffer.subarray(4, 4 + msgLength);
      this.buffer = this.buffer.subarray(4 + msgLength);
      messages.push(JSON.parse(body.toString('utf8')));
    }

    return messages;
  }

  pendingBytes(): number {
    return this.buffer.length;
  }
}
