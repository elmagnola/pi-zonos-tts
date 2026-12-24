import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { freshDefaultConfig, type PiZonosConfig } from "../src/config.ts";
import { ZonosClient } from "../src/zonos/client.ts";
import { HttpZonosTransport, HttpError } from "../src/zonos/http.ts";

function wav(): Buffer {
  const buffer = Buffer.alloc(46);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(38, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(44100, 24);
  buffer.writeUInt32LE(88200, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(2, 40);
  return buffer;
}

async function server(handler: (request: IncomingMessage, response: ServerResponse, body: string) => void) {
  const instance = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => handler(request, response, body));
  });
  instance.listen(0, "127.0.0.1");
  await once(instance, "listening");
  const address = instance.address();
  if (!address || typeof address === "string") throw new Error("Missing test server port");
  return { instance, baseUrl: `http://127.0.0.1:${address.port}` };
}

function config(baseUrl: string): PiZonosConfig {
  const value = freshDefaultConfig();
  value.http.baseUrl = baseUrl;
  value.http.healthTimeoutMs = 500;
  value.http.requestTimeoutMs = 1000;
  value.cli.path = "zonos3";
  return value;
}

test("HTTP adapter sends shared options and bearer auth, then validates WAV", async () => {
  let captured: { authorization?: string; body: Record<string, unknown> } = { body: {} };
  const target = await server((request, response, body) => {
    captured = { authorization: request.headers.authorization, body: JSON.parse(body) as Record<string, unknown> };
    response.writeHead(200, { "Content-Type": "audio/wav" });
    response.end(wav());
  });
  const previousToken = process.env.ZONOS3_ACCESS_TOKEN;
  process.env.ZONOS3_ACCESS_TOKEN = "test-secret";
  try {
    const settings = config(target.baseUrl);
    settings.zonos.speakingRate = 18;
    const result = await new HttpZonosTransport().synthesize("hello", settings, new AbortController().signal);
    assert.equal(result.toString("ascii", 0, 4), "RIFF");
    assert.equal(captured.authorization, "Bearer test-secret");
    assert.equal(captured.body.text, "hello");
    assert.equal(captured.body.stream, false);
    assert.equal(captured.body.format, "wav");
    assert.deepEqual(captured.body.condition_values, { speaking_rate: 18, fmax: 16000 });
  } finally {
    if (previousToken === undefined) delete process.env.ZONOS3_ACCESS_TOKEN;
    else process.env.ZONOS3_ACCESS_TOKEN = previousToken;
    target.instance.close();
    await once(target.instance, "close");
  }
});

test("auto transport falls back after a post-health connection failure", async () => {
  const target = await server((request, response) => {
    if (request.url === "/v2/health") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"status":"ok"}');
      return;
    }
    request.socket.destroy();
  });
  try {
    const client = new ZonosClient();
    let fallback = false;
    client.cli.synthesize = async () => {
      fallback = true;
      return wav();
    };
    const result = await client.synthesize("hello", config(target.baseUrl), new AbortController().signal);
    assert.equal(fallback, true);
    assert.equal(result.transport, "cli");
    assert.match(result.warnings.join(" "), /used CLI fallback/);
  } finally {
    target.instance.close();
    await once(target.instance, "close");
  }
});

test("auto transport is HTTP-only while cli.path is empty", async () => {
  const target = await server((_request, response) => {
    response.writeHead(503, { "Content-Type": "application/json" });
    response.end("{\"detail\":\"busy\"}");
  });
  try {
    const client = new ZonosClient();
    const settings = config(target.baseUrl);
    settings.cli.path = "";
    await assert.rejects(
      client.synthesize("hello", settings, new AbortController().signal),
      /cli.path is not configured/,
    );
  } finally {
    target.instance.close();
    await once(target.instance, "close");
  }
});

test("HTTP validation errors never invoke CLI fallback", async () => {
  const target = await server((request, response) => {
    if (request.url === "/v2/health") {
      response.writeHead(200);
      response.end("{}");
      return;
    }
    response.writeHead(422, { "Content-Type": "application/json" });
    response.end('{"detail":"invalid option"}');
  });
  try {
    const client = new ZonosClient();
    let fallback = false;
    client.cli.synthesize = async () => { fallback = true; return wav(); };
    await assert.rejects(
      client.synthesize("hello", config(target.baseUrl), new AbortController().signal),
      (error: unknown) => error instanceof HttpError && error.status === 422 && !error.retryable,
    );
    assert.equal(fallback, false);
  } finally {
    target.instance.close();
    await once(target.instance, "close");
  }
});
