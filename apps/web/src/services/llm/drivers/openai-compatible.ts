import "server-only";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import type { OpenAICompatibleLLMConfig } from "@/config/schema";

import type { LlmModels } from "../types";

function isDeepSeek(baseUrl: string): boolean {
  return new URL(baseUrl).hostname === "api.deepseek.com";
}

export function createOpenAiCompatibleDriver(cfg: OpenAICompatibleLLMConfig): LlmModels {
  const provider = createOpenAICompatible({
    name: cfg.name ?? "openai-compatible",
    baseURL: cfg.baseUrl,
    apiKey: cfg.apiKey,
    supportsStructuredOutputs: cfg.structuredOutputs,
    transformRequestBody: isDeepSeek(cfg.baseUrl)
      ? (body) => ({ reasoning_effort: "low", ...body })
      : undefined,
  });
  return {
    chat: provider(cfg.chatModel),
    smartReply: provider(cfg.smartReplyModel),
    classifier: provider(cfg.classifierModel),
    summary: provider(cfg.summaryModel),
  };
}
