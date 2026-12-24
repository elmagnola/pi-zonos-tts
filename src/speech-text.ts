import type { MarkdownSpeechPolicy, ResponseConfig } from "./config.ts";

function decodeEntities(text: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) {
      return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
    }
    if (code.startsWith("#")) return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
    return named[code.toLowerCase()] ?? entity;
  });
}

// A speech model pronounces every glyph it is handed, so paths, hostnames,
// opaque hashes, and emoji turn into garbage phonemes. These patterns remove
// the noisy tokens whole; the character scrub then drops whatever symbols are
// left over.
const SPEAKABLE_FILE_SUFFIXES = [
  "com", "org", "net", "io", "dev", "ai", "app", "co", "gov", "edu", "info", "me",
  "uk", "de", "fr", "jp", "cn", "ru", "nl", "se", "ca", "au", "us", "eu", "xyz",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "jsonc", "md", "txt", "py", "rb",
  "go", "rs", "c", "h", "cpp", "hpp", "cs", "java", "kt", "swift", "sh", "bash", "zsh",
  "yml", "yaml", "toml", "ini", "conf", "cfg", "log", "html", "htm", "css", "scss", "xml",
  "csv", "tsv", "sql", "db", "lock", "env", "patch", "diff", "png", "jpg", "jpeg", "gif",
  "svg", "webp", "mp3", "wav", "ogg", "mp4", "mkv", "webm", "pdf", "zip", "gz", "tar",
  "tgz", "exe", "dll", "so", "dylib", "bin", "npy", "npz", "gguf", "safetensors",
  "woff", "woff2",
].join("|");

const URL_PATTERN = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>"')]+/gi;
const WINDOWS_PATH_PATTERN = /(?<![\w])(?:[a-z]:\\|\\\\)[^\s"'`)]*/gi;
const UNIX_PATH_PATTERN = /(?<![\w~./-])(?:~|\.{1,2})?\/[\w.@%+~-]+(?:\/[\w.@%+~-]+)*/g;
const FILE_TOKEN_PATTERN = new RegExp(
  `(?<![\\w@./-])(?:[a-z0-9_-]+\\.)+(?:${SPEAKABLE_FILE_SUFFIXES})(?![\\w-])`,
  "gi",
);
// Long mixed alphanumeric runs are ids, hashes, or base64; never words.
const OPAQUE_TOKEN_PATTERN = /(?<![A-Za-z0-9])(?=[A-Za-z0-9]{16,}(?![A-Za-z0-9]))(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{16,}/g;
const PAUSE_SECTION = "\u241E";
const PAUSE_PARAGRAPH = "\u241F";
// Record/unit separators survive symbol scrubbing as internal pause cues.
const UNSPEAKABLE_CHARS = /[^\p{L}\p{M}\p{N}\s.,!?;:'"()\u2018\u2019\u201C\u201D\u2026:\-\u241E\u241F]/gu;
const UNSPEAKABLE_CHARS_WITH_URLS = /[^\p{L}\p{M}\p{N}\s.,!?;:'"()\u2018\u2019\u201C\u201D\u2026:\-/\u241E\u241F]/gu;

export function scrubSpeechSymbols(input: string, policy: MarkdownSpeechPolicy): string {
  const keepsUrls = policy.links === "label-and-url";
  let text = keepsUrls ? input : input.replace(URL_PATTERN, " ");
  text = text.replace(WINDOWS_PATH_PATTERN, " ");
  text = text.replace(UNIX_PATH_PATTERN, " ");
  text = text.replace(FILE_TOKEN_PATTERN, " ");
  text = text.replace(OPAQUE_TOKEN_PATTERN, " ");
  text = text.replace(/\$\s*(\d(?:[\d,]*\d)?(?:\.\d+)?)/g, " $1 dollars ");
  text = text.replace(/(^|[\s(])~\s*(?=\d)/g, "$1about ");
  text = text.replace(/&+/g, " and ");
  text = text.replace(/(\d)\s*%/g, "$1 percent ");
  // Split camelCase identifiers so the model says "inline code", not "inlinecode".
  text = text.replace(/([a-z])(?=[A-Z][a-z])/g, "$1 ");
  text = text.replace(keepsUrls ? UNSPEAKABLE_CHARS_WITH_URLS : UNSPEAKABLE_CHARS, " ");
  text = text.replace(/\s+([,.;:!?\u2026])/g, "$1");
  text = text.replace(/([,;:])\1+/g, "$1");
  text = text.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
  text = text.replace(/\(\s*\)/g, " ");
  text = text.replace(/(?:^|\s)[,;:]+(?=\s|$)/g, " ");
  return text;
}

const ATX_HEADING = /^\s{0,3}#{1,6}\s+\S/;
const SETEXT_UNDERLINE = /^\s{0,3}(?:=+|-{3,})\s*$/;
const HORIZONTAL_RULE = /^\s{0,3}(?:(?:[-*_])\s*){3,}$/;
const BOLD_HEADING = /^\s{0,3}\*\*[^*]+\*\*\s*:?\s*$/;
const LABEL_LINE = /^\s{0,3}[A-Z][\p{L}\p{N}\s&/()'-]{0,48}:\s*$/u;
const INLINE_LABEL = /^(\s{0,3}\*\*[^*]{2,48}(?::\*\*|\*\*:))\s+/;
const SHORT_TITLE = /^\s{0,3}[\p{Lu}][\p{L}\p{N}\s&/()'-]{0,60}$/u;

function isHeadingLine(line: string, next: string | undefined): boolean {
  if (ATX_HEADING.test(line)) return true;
  if (line.trim() && next && SETEXT_UNDERLINE.test(next)) return true;
  if (BOLD_HEADING.test(line) || LABEL_LINE.test(line)) return true;
  if (next?.trim() || !SHORT_TITLE.test(line)) return false;
  // A standalone title-case line (not a lowercase sentence) separated by a blank line.
  const words = line.trim().split(/\s+/);
  if (words.length > 8) return false;
  const capitalized = words.filter((word) => /^[\p{Lu}]/u.test(word)).length;
  return capitalized === words.length || (words.length > 1 && capitalized / words.length >= 0.5);
}

export function cleanSpeechText(input: string, policy: MarkdownSpeechPolicy, keepPauses = false): string {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const output: string[] = [];
  let fence: { character: string; length: number } | null = null;
  const markPause = (pause: string) => {
    const last = output.at(-1);
    if (last !== undefined && !last.endsWith(PAUSE_SECTION) && !last.endsWith(PAUSE_PARAGRAPH)) {
      output[output.length - 1] = `${last}${pause}`;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const next = lines[index + 1];
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) {
      const character = marker[1][0];
      if (!fence) {
        markPause(PAUSE_PARAGRAPH);
        fence = { character, length: marker[1].length };
        continue;
      }
      if (fence.character === character && marker[1].length >= fence.length) {
        fence = null;
        markPause(PAUSE_PARAGRAPH);
      }
      continue;
    }
    if (fence && policy.fencedCode === "skip") continue;
    if (HORIZONTAL_RULE.test(line)) {
      markPause(PAUSE_SECTION);
      continue;
    }
    if (!line.trim()) {
      markPause(PAUSE_PARAGRAPH);
      continue;
    }
    const heading = isHeadingLine(line, next);
    if (heading) markPause(PAUSE_SECTION);
    let content = line;
    const inlineLabel = content.match(INLINE_LABEL);
    if (inlineLabel) content = `${inlineLabel[1]}${PAUSE_SECTION}${content.slice(inlineLabel[0].length)}`;
    output.push(heading || inlineLabel ? `${content}${PAUSE_SECTION}` : content);
  }

  let text = output.join("\n");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => policy.images === "alt" ? alt : "");
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label: string, url: string) => {
    if (policy.links === "skip") return "";
    return policy.links === "label-and-url" ? `${label} (${url})` : label;
  });
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
  text = text.replace(/^\s*\[[^\]]+\]:\s+\S+.*$/gm, "");
  text = text.replace(/`([^`\n]+)`/g, (_, code: string) => policy.inlineCode === "speak" ? code : "");
  text = text.replace(/<\/?[A-Za-z][^>]*>/g, "");
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*(?:[-+*]|\d+[.)])\s+/gm, "");
  text = text.replace(/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/gm, "");
  text = text.replace(/\s*\|\s*/g, ", ");
  text = text.replace(/(\*\*|~~|\*)/g, "");
  // Underscores between alphanumerics are identifiers, not emphasis.
  text = text.replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, "");
  text = decodeEntities(text);
  text = scrubSpeechSymbols(text, policy);

  const cleaned = text.split("\n").map((line) => line.replace(/[\t ]+/g, " ").trim().replace(/[\s,]+$/u, ""))
    .filter((line) => /[\p{L}\p{N}]/u.test(line)).join("\n")
    .replace(/\n{3,}/g, "\n\n").trim();
  return keepPauses ? cleaned : cleaned.replaceAll(PAUSE_SECTION, "").replaceAll(PAUSE_PARAGRAPH, "");
}

function codePointLength(text: string): number {
  return Array.from(text).length;
}

function hardSlice(text: string, limit: number): [string, string] {
  const characters = Array.from(text);
  return [characters.slice(0, limit).join(""), characters.slice(limit).join("")];
}

function preferredSlice(text: string, limit: number): [string, string] {
  const characters = Array.from(text);
  if (characters.length <= limit) return [text, ""];
  const minimumSentenceBreak = Math.floor(limit * 0.5);
  for (let index = limit; index >= minimumSentenceBreak; index -= 1) {
    if (!/\s/u.test(characters[index] ?? "")) continue;
    const before = characters.slice(Math.max(0, index - 3), index).join("");
    if (/[.!?…]["')\]]?$/u.test(before)) {
      return [characters.slice(0, index).join(""), characters.slice(index).join("")];
    }
  }
  for (let index = limit; index > 0; index -= 1) {
    if (/\s/u.test(characters[index - 1] ?? "")) {
      return [characters.slice(0, index - 1).join(""), characters.slice(index - 1).join("")];
    }
  }
  return hardSlice(text, limit);
}

export function chunkSpeechText(text: string, limit: number): string[] {
  if (limit < 1) throw new Error("Chunk size must be positive");
  const chunks: string[] = [];
  let remaining = text.trim();
  while (remaining && codePointLength(remaining) > limit) {
    const [head, tail] = preferredSlice(remaining, limit);
    const chunk = head.trim();
    if (chunk) chunks.push(chunk);
    remaining = tail.trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export interface SpeechChunk {
  text: string;
  pauseAfterMs: number;
  isHeading: boolean;
}

export interface PreparedSpeech {
  chunks: SpeechChunk[];
  truncated: boolean;
}

// An unpunctuated tail makes the model predict end-of-audio before finishing
// the last word; closing every chunk gives it a sentence boundary to settle on.
function closeSentence(text: string): string {
  const trimmed = text.trimEnd();
  if (/[.!?…]["')\]”’]?$/u.test(trimmed)) return trimmed;
  return `${trimmed.replace(/[,;:]+$/u, "")}.`;
}

export function prepareSpeech(input: string, config: ResponseConfig): PreparedSpeech {
  let text = cleanSpeechText(input, config.markdown, true);
  let truncated = false;
  const pausePattern = new RegExp(`[${PAUSE_SECTION}${PAUSE_PARAGRAPH}]`, "g");
  if (codePointLength(text.replace(pausePattern, "")) > config.maxCharacters) {
    if (config.overflow === "reject") {
      throw new Error(`Speech text exceeds the ${config.maxCharacters}-character limit`);
    }
    text = hardSlice(text, config.maxCharacters - (config.closeSentences ? 1 : 0))[0];
    truncated = true;
  }
  const chunkLimit = Math.max(1, config.chunkCharacters - (config.closeSentences ? 1 : 0));
  const segments = text.split(new RegExp(`([${PAUSE_SECTION}${PAUSE_PARAGRAPH}])`));
  const sections: { text: string; delimiter: string | undefined }[] = [];
  for (let index = 0; index < segments.length; index += 2) {
    const section = segments[index]?.trim();
    if (section) sections.push({ text: section, delimiter: segments[index + 1] });
  }
  if (sections.length) sections[sections.length - 1].delimiter = undefined;
  const chunks: SpeechChunk[] = [];
  for (const { text: section, delimiter } of sections) {
    const parts = chunkSpeechText(section, chunkLimit);
    const isHeading = delimiter === PAUSE_SECTION && section.split(/\s+/).length <= 10;
    parts.forEach((part, partIndex) => {
      chunks.push({
        text: config.closeSentences ? closeSentence(part) : part,
        pauseAfterMs: delimiter && partIndex === parts.length - 1 ? config.sectionPauseMs : 0,
        isHeading: isHeading && partIndex === parts.length - 1,
      });
    });
  }
  return { chunks, truncated };
}
