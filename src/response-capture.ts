import type { ResponseMode } from "./config.ts";

export interface CaptureBlock {
  type: "text" | "other";
  text?: string;
}

export interface CaptureMessage {
  role: string;
  content?: unknown;
  stopReason?: string;
}

export interface StreamUpdate {
  assistantMessageEvent?: unknown;
}

interface CapturedMessage {
  role: string;
  stopReason?: string;
  blocks: CaptureBlock[];
}

function isFinalSuccess(message: CapturedMessage, includeTruncated: boolean): boolean {
  return message.role === "assistant" && (
    message.stopReason === "stop" || (includeTruncated && message.stopReason === "length")
  );
}

function isEligibleStreamingMessage(message: CaptureMessage, includeTruncated: boolean): boolean {
  return message.role === "assistant" && (
    message.stopReason === "stop" || message.stopReason === "toolUse" ||
    (includeTruncated && message.stopReason === "length")
  );
}

function textBlocks(message: CapturedMessage): string[] {
  return message.blocks.flatMap((block) => block.type === "text" && block.text?.trim() ? [block.text.trim()] : []);
}

function projectMessage(message: CaptureMessage): CapturedMessage {
  const blocks: CaptureBlock[] = [];
  if (message.role === "assistant" && Array.isArray(message.content)) {
    for (const value of message.content) {
      if (!value || typeof value !== "object") continue;
      const block = value as { type?: unknown; text?: unknown };
      if (block.type === "text" && typeof block.text === "string") {
        blocks.push({ type: "text", text: block.text });
      } else {
        blocks.push({ type: "other" });
      }
    }
  }
  return { role: message.role, stopReason: message.stopReason, blocks };
}

export class ResponseCapture {
  private run = 0;
  private messages: CapturedMessage[] = [];
  private streamingMessages = new WeakSet<object>();
  private liveMessage = 0;
  private liveBlocks = new Set<string>();
  private liveSawTextEnd = false;

  startRun(): number {
    this.run += 1;
    this.messages = [];
    this.streamingMessages = new WeakSet<object>();
    this.liveMessage = 0;
    this.liveBlocks = new Set<string>();
    this.liveSawTextEnd = false;
    return this.run;
  }

  startAssistantMessage(): void {
    this.liveMessage += 1;
    this.liveBlocks = new Set<string>();
  }

  get hasLiveTextEnd(): boolean {
    return this.liveSawTextEnd;
  }

  // Pi streams one text_end per completed text block; thinking blocks arrive
  // as thinking_end and are ignored. Index keys dedupe repeated updates.
  extractTextEndBlock(update: StreamUpdate): string | null {
    const event = update?.assistantMessageEvent;
    if (!event || typeof event !== "object") return null;
    const candidate = event as { type?: unknown; contentIndex?: unknown; content?: unknown };
    if (candidate.type !== "text_end" || typeof candidate.content !== "string") return null;
    const index = typeof candidate.contentIndex === "number" ? candidate.contentIndex : 0;
    const key = `${this.liveMessage}:${index}`;
    if (this.liveBlocks.has(key)) return null;
    this.liveBlocks.add(key);
    this.liveSawTextEnd = true;
    return candidate.content.trim() || null;
  }

  capture(messages: readonly CaptureMessage[]): void {
    this.messages = messages.map(projectMessage);
  }

  clear(): void {
    this.messages = [];
  }

  extractStreaming(message: CaptureMessage, includeTruncated: boolean): string | null {
    if (!isEligibleStreamingMessage(message, includeTruncated)) return null;
    if ((typeof message === "object" && message !== null) && this.streamingMessages.has(message)) return null;
    if (typeof message === "object" && message !== null) this.streamingMessages.add(message);
    const text = textBlocks(projectMessage(message)).join("\n\n");
    return text || null;
  }

  extract(mode: Exclude<ResponseMode, "all-text">, includeTruncated: boolean): string {
    const finalIndex = this.messages.findLastIndex((message) => message.role === "assistant");
    if (finalIndex < 0 || !isFinalSuccess(this.messages[finalIndex], includeTruncated)) return "";
    const finalMessage = this.messages[finalIndex];

    if (mode === "final-block") return textBlocks(finalMessage).at(-1) ?? "";
    if (mode === "final-message") return textBlocks(finalMessage).join("\n\n");

    let start = 0;
    for (let index = 0; index < finalIndex; index += 1) {
      if (this.messages[index].role === "toolResult") start = index + 1;
    }
    return this.messages.slice(start, finalIndex + 1).flatMap((message) => {
      if (message.role !== "assistant") return [];
      if (!["stop", "toolUse"].includes(message.stopReason ?? "") && !(includeTruncated && message.stopReason === "length")) return [];
      return textBlocks(message);
    }).join("\n\n");
  }
}
