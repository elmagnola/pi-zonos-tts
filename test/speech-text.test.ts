import test from "node:test";
import assert from "node:assert/strict";
import { freshDefaultConfig } from "../src/config.ts";
import { chunkSpeechText, cleanSpeechText, prepareSpeech } from "../src/speech-text.ts";

const policy = freshDefaultConfig().response.markdown;

test("markdown cleanup keeps prose but not code, URLs, or image markup", () => {
  const cleaned = cleanSpeechText([
    "# Heading",
    "```js",
    "secretCode()",
    "```",
    "Read [the docs](https://example.com/secret) and `inlineCode`.",
    "![diagram](https://example.com/image.png)",
  ].join("\n"), policy);
  assert.equal(cleaned, "Heading\nRead the docs and inline Code.");
  assert.doesNotMatch(cleaned, /secretCode|example\.com|```|!\[/);
});

test("symbol soup, paths, hashes, and emoji are stripped from spoken text", () => {
  const cleaned = cleanSpeechText([
    "- Ran `npm test` → **14/14** passed 🎉 (~99.8% coverage)",
    "- Cost: $1,204.50, saved 60%",
    "- Hash: bc381d89ba5d1a96b9bffeb847a7e398d1086193adedd67379cd25ebee8085df",
    "- Patched ~/projects/app/src/speech-text.ts + /etc/hosts & C:\\Users\\me\\x.yml",
    "- Visit https://example.com/docs and www.example.org for details",
    "- Rename snake_case_idents and camelCaseNames (a/b test)",
  ].join("\n"), policy);
  assert.equal(cleaned, [
    "Ran npm test 14 14 passed (about 99.8 percent coverage)",
    "Cost: 1,204.50 dollars, saved 60 percent",
    "Hash:",
    "Patched and",
    "Visit and for details",
    "Rename snake case idents and camel Case Names (a b test)",
  ].join("\n"));
});

test("cleanup policies can speak code, link destinations, and image alt text", () => {
  const cleaned = cleanSpeechText("```ts\nconst x = 1;\n```\n[label](https://example.com) ![alt text](image.png)", {
    fencedCode: "speak", inlineCode: "speak", links: "label-and-url", images: "alt",
  });
  assert.match(cleaned, /const x\s+1;/);
  assert.match(cleaned, /label \(https:\/\/example\.com\)/);
  assert.match(cleaned, /alt text/);
});

test("chunking respects code-point limits and never splits Unicode surrogates", () => {
  const input = "One sentence. Two sentence! Three sentence? ".repeat(20) + "😀".repeat(800);
  const chunks = chunkSpeechText(input, 80);
  assert.ok(chunks.length > 5);
  for (const chunk of chunks) {
    assert.ok(Array.from(chunk).length <= 80);
    assert.doesNotMatch(chunk, /[\uD800-\uDBFF]$/);
    assert.doesNotMatch(chunk, /^[\uDC00-\uDFFF]/);
  }
  assert.equal(chunks.join("").replace(/\s+/gu, ""), input.replace(/\s+/gu, ""));
});

test("sentence closing pads unpunctuated chunk tails without doubling punctuation", () => {
  const config = freshDefaultConfig().response;
  config.chunkCharacters = 600;
  assert.deepEqual(prepareSpeech("A trailing phrase with no stop", config).chunks.map((c) => c.text), ["A trailing phrase with no stop."]);
  assert.deepEqual(prepareSpeech("Already finished!", config).chunks.map((c) => c.text), ["Already finished!"]);
  config.closeSentences = false;
  assert.deepEqual(prepareSpeech("No ending punctuation", config).chunks.map((c) => c.text), ["No ending punctuation"]);
});

test("sections and paragraphs split into chunks with audible pauses", () => {
  const config = freshDefaultConfig().response;
  config.chunkCharacters = 600;
  const markdown = "## Root Cause\n\nThe root cause of XYZ is a stale cache"
    + "\n\n## Fix\nClear the cache before replying";
  assert.deepEqual(prepareSpeech(markdown, config).chunks, [
    { text: "Root Cause.", pauseAfterMs: 400, isHeading: true },
    { text: "The root cause of XYZ is a stale cache.", pauseAfterMs: 400, isHeading: false },
    { text: "Fix.", pauseAfterMs: 400, isHeading: true },
    { text: "Clear the cache before replying.", pauseAfterMs: 0, isHeading: false },
  ]);

  // Other common section renderings: bold labels, inline colon labels, plain titles, setext headings.
  const bold = prepareSpeech("**Root Cause:** The cache is stale", config).chunks;
  assert.deepEqual(bold, [
    { text: "Root Cause.", pauseAfterMs: 400, isHeading: true },
    { text: "The cache is stale.", pauseAfterMs: 0, isHeading: false },
  ]);
  const plain = prepareSpeech("Root Cause\n\nThe cache is stale", config).chunks;
  assert.deepEqual(plain.map((c) => c.text), ["Root Cause.", "The cache is stale."]);
  const setext = prepareSpeech("Root Cause\n==========\nThe cache is stale", config).chunks;
  assert.deepEqual(setext.map((c) => c.text), ["Root Cause.", "The cache is stale."]);
  const noBlank = prepareSpeech("## Root Cause\nThe cache is stale", config).chunks;
  assert.equal(noBlank[0].pauseAfterMs, 400);

  config.sectionPauseMs = 0;
  assert.ok(prepareSpeech(markdown, config).chunks.every((c) => c.pauseAfterMs === 0));
});

test("overflow is explicit and empty cleaned text produces no chunks", () => {
  const config = freshDefaultConfig().response;
  config.maxCharacters = 100;
  config.chunkCharacters = 20;
  assert.throws(() => prepareSpeech("x".repeat(101), config), /exceeds/);
  config.overflow = "truncate";
  const prepared = prepareSpeech("x".repeat(101), config);
  assert.equal(prepared.truncated, true);
  assert.ok(prepared.chunks.map((c) => c.text).join("").replace(/\./g, "").length <= config.maxCharacters);
  for (const chunk of prepared.chunks) assert.ok(chunk.text.length <= config.chunkCharacters);
  assert.deepEqual(prepareSpeech("```\nhidden\n```", config).chunks, []);
});
