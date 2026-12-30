/**
 * Talks to the configured AI provider (OpenAI, Anthropic or Gemini) and streams the answer.
 * Used by the /ai/chat route and by the AI eval script (ai-eval/ai-eval.ts), so both see the same behaviour.
 */
import { getOpenAiClient } from "@workspace/integrations-openai-ai-server";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import type { ChatTurn } from "./ai-prompt";

// Model IDs are centralized so they are easy to review/update in one place when a
// provider rotates or deprecates a snapshot (a hardcoded, deprecated id silently
// 500s mid-lesson). Keep these current. PYLEARN_OPENAI_MODEL overrides the OpenAI model
// (used by the AI eval to compare models).
export const MODELS = {
  openai: "gpt-5.4-mini",
  anthropic: "claude-sonnet-4-6",
  gemini: "gemini-flash-latest",
} as const;

/** The answer hit the length limit. Thrown so that nobody works with half a program. */
export class AnswerTooLongError extends Error {
  constructor() { super("The answer was too long and got cut off."); }
}

export function resolveApiKey(config: { provider: string; apiKey: string | null }): string | null {
  if (config.provider === "openai") return null;
  const key = config.apiKey;
  if (!key) return null;
  if (key.startsWith("ENV:")) {
    const envName = key.slice(4);
    return process.env[envName] || null;
  }
  return key;
}

export async function streamFromProvider(
  config: { provider: string; apiKey: string | null; mode: string },
  systemPrompt: string,
  conversation: ChatTurn[],
  onText: (text: string) => void,
  shouldStop: () => boolean = () => false
): Promise<string> {
  let fullContent = "";

  if (config.provider === "openai") {
    const client = getOpenAiClient(config.apiKey);
    const stream = await client.chat.completions.create({
      model: process.env.PYLEARN_OPENAI_MODEL || MODELS.openai,
      // gpt-5.x models count hidden reasoning tokens against this cap too, so leave room for a whole file.
      max_completion_tokens: 16384,
      messages: [{ role: "system" as const, content: systemPrompt }, ...conversation],
      stream: true,
    });

    let finishReason: string | null = null;
    for await (const chunk of stream) {
      if (shouldStop()) break;
      const content = chunk.choices[0]?.delta?.content;
      if (content) {
        fullContent += content;
        onText(content);
      }
      finishReason = chunk.choices[0]?.finish_reason ?? finishReason;
    }
    if (finishReason === "length") {
      // Tell the student instead of leaving a half answer (an agent change would be incomplete).
      throw new AnswerTooLongError();
    }
  } else if (config.provider === "anthropic") {
    const apiKey = resolveApiKey(config);
    if (!apiKey) {
      throw new Error("Anthropic API key not configured");
    }
    
    const anthropic = new Anthropic({ apiKey });
    const nonSystemMessages = conversation.map(m => ({ role: m.role, content: m.content }));

    const stream = anthropic.messages.stream({
      model: MODELS.anthropic,
      max_tokens: 8192,
      system: systemPrompt,
      messages: nonSystemMessages,
    });

    for await (const event of stream) {
      if (shouldStop()) break;
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        const content = event.delta.text;
        fullContent += content;
        onText(content);
      }
      if (event.type === "message_delta" && event.delta.stop_reason === "max_tokens") throw new AnswerTooLongError();
    }
  } else if (config.provider === "gemini") {
    const apiKey = resolveApiKey(config);
    if (!apiKey) {
      throw new Error("Gemini API key not configured");
    }
    
    const genAI = new GoogleGenAI({ apiKey });
    const nonSystemMessages = conversation.map(m => ({
        role: m.role === "assistant" ? ("model" as const) : ("user" as const),
        parts: [{ text: m.content }],
      }));

    const response = await genAI.models.generateContentStream({
      model: MODELS.gemini,
      config: { systemInstruction: systemPrompt },
      contents: nonSystemMessages,
    });

    for await (const chunk of response) {
      if (shouldStop()) break;
      const text = chunk.text;
      if (text) {
        fullContent += text;
        onText(text);
      }
      if (chunk.candidates?.[0]?.finishReason === "MAX_TOKENS") throw new AnswerTooLongError();
    }
  }

  return fullContent;
}
