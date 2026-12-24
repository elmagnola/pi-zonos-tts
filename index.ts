import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerTtsCommand } from "./src/commands.ts";
import { DEFAULT_CONFIG } from "./src/config.ts";
import { ExtensionController } from "./src/controller.ts";
import type { CaptureMessage } from "./src/response-capture.ts";

export default function (pi: ExtensionAPI) {
  const capablePi = pi as ExtensionAPI & {
    registerCapabilities?: (capabilities: { messagesReadOnly: boolean }) => void;
  };
  capablePi.registerCapabilities?.({ messagesReadOnly: true });
  const controller = new ExtensionController();
  const toggle = (ctx: ExtensionContext) => {
    controller.setContext(ctx);
    const enabled = controller.toggle();
    controller.notify(`Zonos TTS ${enabled ? "enabled" : "disabled"}.`);
  };

  try {
    pi.registerShortcut(controller.config.shortcut as Parameters<ExtensionAPI["registerShortcut"]>[0], { description: "Toggle ZONOS3 speech", handler: toggle });
  } catch {
    controller.reportRegistrationError(`Invalid shortcut ${controller.config.shortcut}; using ${DEFAULT_CONFIG.shortcut}`);
    pi.registerShortcut(DEFAULT_CONFIG.shortcut as Parameters<ExtensionAPI["registerShortcut"]>[0], { description: "Toggle ZONOS3 speech", handler: toggle });
  }

  registerTtsCommand(pi, controller);

  pi.on("session_start", (_event, ctx) => controller.sessionStart(ctx));
  pi.on("agent_start", (_event, ctx) => controller.agentStart(ctx));
  pi.on("tool_call", (event, ctx) => controller.toolCall(event, ctx));
  pi.on("message_start", (event, ctx) => controller.messageStart(event as { message?: CaptureMessage }, ctx));
  pi.on("message_update", (event, ctx) => controller.messageUpdate(event, ctx));
  pi.on("message_end", (event, ctx) => controller.messageEnd(event.message as CaptureMessage, ctx));
  pi.on("agent_end", (event, ctx) => controller.agentEnd(event.messages as readonly CaptureMessage[], ctx));
  pi.on("agent_settled", (event, ctx) => controller.agentSettled(event.aborted, ctx));
  pi.on("session_shutdown", (_event, ctx) => controller.shutdown(ctx));
}
