import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseSegmentsResponse } from '../core/transports/prompt';
import { SegmentMismatchError } from '../core/transports/interface';
import { buildCliInvocation, type BuildCliInvocationInput } from './cli-presets';

const DEFAULT_TIMEOUT_MS = 60_000;

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function isBinaryOnPath(binaryName: string): boolean {
  if (!binaryName) return false;
  if (path.isAbsolute(binaryName)) {
    return isExecutableFile(binaryName);
  }

  const pathEnv = process.env.PATH ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';')
      : [''];

  // Include standard macOS Homebrew / local bin locations that GUI browsers sometimes omit from PATH
  const extraDirs =
    process.platform === 'darwin'
      ? ['/opt/homebrew/bin', '/usr/local/bin', `${process.env.HOME ?? ''}/.local/bin`]
      : process.platform === 'linux'
        ? ['/usr/local/bin', `${process.env.HOME ?? ''}/.local/bin`]
        : [];

  const searchDirs = Array.from(new Set([...dirs, ...extraDirs]));
  for (const dir of searchDirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, binaryName + ext);
      if (isExecutableFile(candidate)) return true;
    }
  }
  return false;
}

export function probeAvailableClis(): Record<string, boolean> {
  return {
    claude: isBinaryOnPath('claude'),
    codex: isBinaryOnPath('codex'),
    gemini: isBinaryOnPath('gemini'),
  };
}

export interface CliRunResult {
  translations: string[];
}

export function runCliTranslation(
  input: BuildCliInvocationInput & { timeoutMs?: number }
): Promise<CliRunResult> {
  const spec = buildCliInvocation(input);
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return new Promise<CliRunResult>((resolve, reject) => {
    // Augment PATH for GUI-launched browsers on macOS/Linux
    const env = { ...process.env };
    if (process.platform === 'darwin' || process.platform === 'linux') {
      const extra = ['/opt/homebrew/bin', '/usr/local/bin', `${process.env.HOME ?? ''}/.local/bin`];
      env.PATH = [env.PATH, ...extra].filter(Boolean).join(path.delimiter);
    }

    const child = spawn(spec.command, spec.args, {
      shell: false, // Hard security invariant: never invoke a shell
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 2000).unref();
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();

      if (timedOut) {
        reject(new Error(`TIMEOUT: Local CLI '${spec.command}' timed out after ${timeoutMs}ms`));
        return;
      }

      if (code !== 0) {
        reject(
          new Error(
            `Local CLI '${spec.command}' exited with code ${code}${stderr ? `: ${stderr.slice(0, 300)}` : ''}`
          )
        );
        return;
      }

      try {
        const translations = parseSegmentsResponse(stdout, input.segments.length);
        resolve({ translations });
      } catch (err) {
        if (err instanceof SegmentMismatchError) {
          reject(err);
        } else {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });

    // Deliver untrusted webpage text strictly via stdin
    child.stdin.on('error', () => {
      // Ignore EPIPE if process exits early
    });
    child.stdin.end(spec.stdinPayload, 'utf8');
  });
}
