import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LocalCliPreset } from '../core/types';
import { parseSegmentsResponse } from '../core/transports/prompt';
import { SegmentMismatchError } from '../core/transports/interface';
import { buildCliInvocation, type BuildCliInvocationInput } from './cli-presets';

const DEFAULT_TIMEOUT_MS = 60_000;
export const MAX_CLI_STDOUT_BYTES = 2 * 1024 * 1024; // 2 MiB hard output cap
export const MAX_CLI_STDERR_BYTES = 256 * 1024; // 256 KiB hard stderr cap

const BASE_ENV_ALLOWLIST = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'TERM',
  'TMPDIR',
  'TMP',
  'TEMP',
  'TZ',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
]);

const PRESET_ENV_PREFIXES: Record<LocalCliPreset, string[]> = {
  claude: ['ANTHROPIC_', 'CLAUDE_'],
  codex: ['OPENAI_', 'CODEX_'],
  gemini: ['GEMINI_', 'GOOGLE_'],
  custom: ['ANTHROPIC_', 'CLAUDE_', 'OPENAI_', 'CODEX_', 'GEMINI_', 'GOOGLE_'],
};

/**
 * Builds a minimized environment for local CLI subprocesses: keeps only
 * runtime essentials, TLS/proxy settings, and the selected provider's auth vars,
 * stripping unrelated host secrets (AWS, GitHub, SSH, database credentials, etc.).
 */
export function buildSanitizedEnv(
  preset: LocalCliPreset,
  sourceEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  const prefixes = PRESET_ENV_PREFIXES[preset];

  for (const [key, val] of Object.entries(sourceEnv)) {
    if (val === undefined) continue;
    if (
      BASE_ENV_ALLOWLIST.has(key) ||
      key.startsWith('LC_') ||
      prefixes.some((p) => key.startsWith(p))
    ) {
      out[key] = val;
    }
  }

  // Augment PATH for GUI-launched browsers on macOS/Linux
  if (process.platform === 'darwin' || process.platform === 'linux') {
    const extra = ['/opt/homebrew/bin', '/usr/local/bin', `${sourceEnv.HOME ?? ''}/.local/bin`];
    out.PATH = [out.PATH, ...extra].filter(Boolean).join(path.delimiter);
  }

  return out;
}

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
  input: BuildCliInvocationInput & {
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
    killGraceMs?: number;
  }
): Promise<CliRunResult> {
  const spec = buildCliInvocation(input);
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxStdoutBytes = input.maxStdoutBytes ?? MAX_CLI_STDOUT_BYTES;
  const maxStderrBytes = input.maxStderrBytes ?? MAX_CLI_STDERR_BYTES;
  const killGraceMs = input.killGraceMs ?? 2000;

  // Create an isolated empty working directory so no project/repo files are in cwd
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gauge-cli-sandbox-'));
  const cleanupSandbox = () => {
    try {
      fs.rmSync(sandboxDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  };

  return new Promise<CliRunResult>((resolve, reject) => {
    const env = buildSanitizedEnv(input.preset);

    const child = spawn(spec.command, spec.args, {
      shell: false, // Hard security invariant: never invoke a shell
      cwd: sandboxDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let exited = false;
    let timedOut = false;
    let outputOverflow = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const terminateChild = () => {
      if (exited) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore if already exited
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          if (!exited) {
            try {
              child.kill('SIGKILL');
            } catch {
              // Ignore
            }
          }
        }, killGraceMs);
        killTimer.unref();
      }
    };

    const clearTimers = () => {
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild();
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > maxStdoutBytes) {
        outputOverflow = true;
        terminateChild();
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxStderrBytes) return;
      const remaining = maxStderrBytes - stderrBytes;
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrBytes += slice.byteLength;
      stderrChunks.push(slice);
    });

    child.on('exit', () => {
      exited = true;
    });

    child.on('error', (err) => {
      exited = true;
      clearTimers();
      cleanupSandbox();
      reject(err);
    });

    child.on('close', (code) => {
      exited = true;
      clearTimers();
      cleanupSandbox();

      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();

      if (timedOut) {
        reject(new Error(`TIMEOUT: Local CLI '${spec.command}' timed out after ${timeoutMs}ms`));
        return;
      }

      if (outputOverflow) {
        reject(
          new Error(
            `Local CLI '${spec.command}' exceeded maximum output limit (${maxStdoutBytes} bytes)`
          )
        );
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
