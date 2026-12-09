import type {
  NativeHostRequest,
  NativeHostResponse,
} from '../core/transports/native-transport';
import { SegmentMismatchError } from '../core/transports/interface';
import { encodeNativeMessage, NativeMessageDecoder } from './framing';
import { probeAvailableClis, runCliTranslation } from './runner';

export const NATIVE_HOST_VERSION = '1.0.0';

export interface NativeHostIO {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  exit?: (code: number) => void;
  handler?: (req: NativeHostRequest) => Promise<NativeHostResponse>;
}

export async function handleNativeRequest(
  req: NativeHostRequest
): Promise<NativeHostResponse> {
  const id = typeof req.id === 'string' ? req.id : 'unknown';

  if (req.type === 'ping') {
    return {
      id,
      ok: true,
      version: NATIVE_HOST_VERSION,
      availableClis: probeAvailableClis(),
    };
  }

  if (req.type === 'translate') {
    if (!req.preset || !Array.isArray(req.segments) || !req.targetLang) {
      return {
        id,
        ok: false,
        code: 'UNKNOWN',
        error: 'Missing required fields: preset, segments, or targetLang',
      };
    }

    try {
      const result = await runCliTranslation({
        preset: req.preset,
        segments: req.segments,
        sourceLang: req.sourceLang ?? 'auto',
        targetLang: req.targetLang,
        customStylePrompt: req.customStylePrompt,
        model: req.model,
        customBinaryPath: req.customBinaryPath,
        customArgs: req.customArgs,
        timeoutMs: req.timeoutMs,
      });

      return {
        id,
        ok: true,
        translations: result.translations,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      let code: NativeHostResponse['code'] = 'UNKNOWN';
      if (err instanceof SegmentMismatchError) {
        code = 'SEGMENT_MISMATCH';
      } else if (message.startsWith('TIMEOUT:')) {
        code = 'TIMEOUT';
      } else if (/ENOENT|not found/i.test(message)) {
        code = 'UNAVAILABLE';
      }
      return {
        id,
        ok: false,
        code,
        error: message,
      };
    }
  }

  return {
    id,
    ok: false,
    code: 'UNKNOWN',
    error: `Unsupported request type: ${String((req as { type?: unknown }).type)}`,
  };
}

/**
 * Starts the Native Messaging Host loop.
 * Guarantees graceful shutdown: when stdin reaches EOF, waits for ALL in-flight
 * async requests to complete and flush to stdout before exiting.
 */
export function startNativeHostLoop(io: NativeHostIO): Promise<void> {
  const decoder = new NativeMessageDecoder();
  const handler = io.handler ?? handleNativeRequest;

  let inFlight = 0;
  let stdinEnded = false;
  let writeChain = Promise.resolve();

  return new Promise<void>((resolveFinished) => {
    const maybeFinish = () => {
      if (stdinEnded && inFlight === 0) {
        void writeChain.then(() => {
          resolveFinished();
          io.exit?.(0);
        });
      }
    };

    const writeResponse = (response: NativeHostResponse): Promise<void> => {
      let frame: Buffer;
      try {
        frame = encodeNativeMessage(response);
      } catch (err) {
        // Fallback compact error frame if response exceeds the 1 MiB Native Messaging limit
        frame = encodeNativeMessage({
          id: response.id,
          ok: false,
          code: 'UNKNOWN',
          error:
            err instanceof Error
              ? err.message
              : 'Native host response exceeded maximum frame size',
        } satisfies NativeHostResponse);
      }

      writeChain = writeChain.then(
        () =>
          new Promise<void>((resolveWrite) => {
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              resolveWrite();
            };
            try {
              // Always wait for the writable stream's completion callback before exiting on EOF
              io.stdout.write(frame, (err) => {
                if (err) {
                  // Stream broken/closed; resolve cleanly so shutdown does not hang
                }
                done();
              });
            } catch {
              done();
            }
          })
      );
      return writeChain;
    };

    const dispatch = (raw: unknown) => {
      inFlight++;
      const req = raw as NativeHostRequest;
      void Promise.resolve()
        .then(() => handler(req))
        .catch(
          (err): NativeHostResponse => ({
            id: typeof req?.id === 'string' ? req.id : 'unknown',
            ok: false,
            code: 'UNKNOWN',
            error: err instanceof Error ? err.message : String(err),
          })
        )
        .then((res) => writeResponse(res))
        .finally(() => {
          inFlight--;
          maybeFinish();
        });
    };

    io.stdin.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      try {
        const messages = decoder.push(buf);
        for (const msg of messages) {
          dispatch(msg);
        }
      } catch (err) {
        void writeResponse({
          id: 'frame_error',
          ok: false,
          code: 'UNKNOWN',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    io.stdin.on('end', () => {
      stdinEnded = true;
      maybeFinish();
    });

    io.stdin.on('close', () => {
      stdinEnded = true;
      maybeFinish();
    });
  });
}

// Execute when run directly as CLI binary (not when imported in Vitest)
const isDirectExecution =
  typeof process !== 'undefined' &&
  typeof process.env?.VITEST === 'undefined' &&
  !process.argv.includes('--library-mode');

if (isDirectExecution) {
  if (process.argv.includes('--version')) {
    process.stdout.write(`gauge-host ${NATIVE_HOST_VERSION}\n`);
    process.exit(0);
  }
  void startNativeHostLoop({
    stdin: process.stdin,
    stdout: process.stdout,
    exit: (code) => process.exit(code),
  });
}
