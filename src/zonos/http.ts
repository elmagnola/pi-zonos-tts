import type { PiZonosConfig } from "../config.ts";
import { buildHttpRequest } from "./options.ts";
import type { Speaker, ZonosTransport } from "./types.ts";
import { readBoundedWav } from "./wav.ts";

export class HttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number, retryable: boolean) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.retryable = retryable;
  }
}

function timeoutSignal(parent: AbortSignal | undefined, milliseconds: number): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const abort = () => controller.abort(parent?.reason);
  if (parent?.aborted) abort();
  else parent?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => {
    const error = new Error("HTTP request timed out");
    error.name = "TimeoutError";
    controller.abort(error);
  }, milliseconds);
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", abort);
    },
  };
}

export class HttpZonosTransport implements ZonosTransport {
  private headers(config: PiZonosConfig): Headers {
    const headers = new Headers({ "Content-Type": "application/json" });
    const tokenName = config.http.tokenEnv;
    const token = tokenName ? process.env[tokenName] : undefined;
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return headers;
  }

  private async request<T>(
    config: PiZonosConfig,
    path: string,
    init: RequestInit,
    timeoutMs: number,
    consume: (response: Response) => Promise<T>,
  ): Promise<T> {
    const timeout = timeoutSignal(init.signal ?? undefined, timeoutMs);
    const headers = this.headers(config);
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    try {
      const response = await fetch(`${config.http.baseUrl}${path}`, { ...init, headers, signal: timeout.signal });
      return await consume(response);
    } finally {
      timeout.dispose();
    }
  }

  async healthy(config: PiZonosConfig): Promise<boolean> {
    try {
      return await this.request(config, "/v2/health", { method: "GET" }, config.http.healthTimeoutMs, async (response) => response.ok);
    } catch {
      return false;
    }
  }

  private async json<T>(config: PiZonosConfig, path: string, signal?: AbortSignal): Promise<T> {
    return this.request(config, path, { method: "GET", signal }, config.http.requestTimeoutMs, async (response) => {
      if (!response.ok) throw new HttpError(`Zonos ${path} returned HTTP ${response.status}`, response.status, response.status >= 500);
      return await response.json() as T;
    });
  }

  async speakers(config: PiZonosConfig, signal?: AbortSignal): Promise<Speaker[]> {
    const body = await this.json<{ speakers?: Speaker[] }>(config, "/v2/speakers", signal);
    if (!Array.isArray(body.speakers)) throw new Error("Zonos returned an invalid speaker list");
    return body.speakers;
  }

  async capabilities(config: PiZonosConfig, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.json<Record<string, unknown>>(config, "/v2/capabilities", signal);
  }

  async controls(config: PiZonosConfig, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.json<Record<string, unknown>>(config, "/v2/controls", signal);
  }

  async synthesize(text: string, config: PiZonosConfig, signal: AbortSignal): Promise<Buffer> {
    return this.request(config, "/v2/generate", {
      method: "POST",
      body: JSON.stringify(buildHttpRequest(text, config)),
      signal,
    }, config.http.requestTimeoutMs, async (response) => {
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300).replace(/\s+/g, " ").trim();
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        throw new HttpError(`Zonos HTTP ${response.status}${detail ? `: ${detail}` : ""}`, response.status, retryable);
      }
      return readBoundedWav(response, config.zonos.maxFrames);
    });
  }
}
