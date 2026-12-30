import { Router, type IRouter } from "express";
import { jsonrepair } from "jsonrepair";
import { eq, and, gt, sql } from "drizzle-orm";
import { db, filesTable, usersTable, studentAccountsTable } from "@workspace/db";
import { collab } from "../lib/collab";
import { getAiConfig } from "../lib/ai-config";
import { AiChatBody, AcceptSuggestionBody, AcceptSuggestionResponse } from "@workspace/api-zod";
import { buildSystemPrompt, buildConversation } from "../lib/ai-prompt";
import { AnswerTooLongError, resolveApiKey, streamFromProvider } from "../lib/ai-provider";
import { applyChanges, type RawChange } from "../lib/suggestion-apply";
import { readSuggestionBlock } from "../lib/suggestion-block";

const router: IRouter = Router();

router.get("/ai/student-config", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }
  const config = await getAiConfig();
  res.json({ mode: config.mode });
});

interface RawSuggestionPayload {
  explanation: string;
  new_content?: string;    // preferred format: the complete updated file
  newContent?: string;     // camelCase alias the AI sometimes emits
  changes?: RawChange[];   // legacy find/replace format — kept as a safety net
  file?: string;
}

// What we send to the client (unchanged — full computed newContent)
interface SuggestionPayload {
  file: string;
  newContent: string;
  explanation: string;
}

/** Parse the AI response and resolve it to a final SuggestionPayload (with computed newContent),
 *  or return an error string, or null if no suggestion was present at all. */
function extractSuggestion(
  fullText: string,
  fileContext: string,
  filename: string,
): { text: string; suggestion: SuggestionPayload | null; error?: string } {
  const tryResolve = (payload: unknown, cleanText: string) => {
    const raw = payload as RawSuggestionPayload | null;
    if (typeof raw?.explanation !== "string" || !raw.explanation) return null;
    // The answer comes from the AI: a file name that is not text would break the page.
    const file = typeof raw.file === "string" ? raw.file : filename;

    // Preferred: the AI returns the complete updated file. No anchor matching, so this
    // can never fail with "could not find" / ambiguous-line errors.
    const fullFile = raw.new_content ?? raw.newContent;
    if (typeof fullFile === "string" && fullFile.trim().length > 0) {
      return {
        suggestion: {
          file,
          newContent: fullFile,
          explanation: raw.explanation,
        },
        cleanText,
      };
    }

    // Safety net: legacy find/replace format, in case the model emits the old shape.
    if (Array.isArray(raw.changes) && raw.changes.length > 0) {
      const result = applyChanges(fileContext, raw.changes);
      if (!result.ok) return { error: result.error, cleanText };
      return {
        suggestion: {
          file,
          newContent: result.result,
          explanation: raw.explanation,
        },
        cleanText,
      };
    }

    return null;
  };

  // Primary format: ---SUGGESTION--- ... ---END_SUGGESTION---
  const block = readSuggestionBlock(fullText);
  if (block) {
    const resolved = tryResolve(block.payload, block.cleanText);
    if (resolved && !("error" in resolved)) return { text: resolved.cleanText, suggestion: resolved.suggestion! };
    const error = resolved?.error ?? "Suggestion JSON could not be read";
    console.error("[AI suggestion]", error);
    return { text: block.cleanText, suggestion: null, error };
  }

  // Fallback: ```suggestion fence
  const fenceMatch = fullText.match(/```suggestion\s*\n([\s\S]*?)\n```/);
  if (fenceMatch) {
    const cleanText = fullText.slice(0, fenceMatch.index).trim();
    try {
      const resolved = tryResolve(JSON.parse(jsonrepair(fenceMatch[1].trim())), cleanText);
      if (resolved) {
        if ('error' in resolved) return { text: resolved.cleanText, suggestion: null, error: resolved.error };
        return { text: resolved.cleanText, suggestion: resolved.suggestion! };
      }
    } catch { /* fall through */ }
  }

  // A plain ```python block stays part of the explanation. It is often only a short example,
  // and offering it as the new file would replace the student's whole program.
  return { text: fullText, suggestion: null };
}

router.post("/ai/chat", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  const parsed = AiChatBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const config = await getAiConfig();

  if (config.mode === "off") {
    res.status(403).json({ code: "ai_off", error: "AI assistance is currently disabled by the teacher." });
    return;
  }

  // Fail fast if the provider key is missing — BEFORE charging a credit, so a
  // misconfiguration never costs the student a credit for a non-answer.
  if (config.provider !== "openai" && !resolveApiKey(config)) {
    res.status(503).json({ code: "not_configured", error: "AI is not configured correctly. Please tell your teacher." });
    return;
  }

  // Credit check + decrement — students only, atomic so concurrent requests can't
  // both read the same balance and double-spend (or grant a free turn).
  let chargedAccountId: string | null = null;
  {
    const [currentUser] = await db.select().from(usersTable).where(eq(usersTable.id, req.user.id));
    if (currentUser?.role === "student") {
      const decremented = await db
        .update(studentAccountsTable)
        .set({ aiCredits: sql`${studentAccountsTable.aiCredits} - 1` })
        .where(and(eq(studentAccountsTable.id, req.user.id), gt(studentAccountsTable.aiCredits, 0)))
        .returning({ id: studentAccountsTable.id });
      if (decremented.length === 0) {
        res.status(403).json({ code: "no_credits", error: "No credits remaining. Contact your teacher for more credits." });
        return;
      }
      chargedAccountId = req.user.id;
    }
  }

  // Refund the credit if the request fails before producing any answer.
  const refundCredit = async () => {
    if (!chargedAccountId) return;
    const id = chargedAccountId;
    chargedAccountId = null;
    try {
      await db
        .update(studentAccountsTable)
        .set({ aiCredits: sql`${studentAccountsTable.aiCredits} + 1` })
        .where(eq(studentAccountsTable.id, id));
    } catch (e) {
      console.error("[ai] credit refund failed:", e);
    }
  };

  // Teacher prompt + fixed ground rules + level rules + PyLearn reference (all modes).
  const systemPrompt = buildSystemPrompt(config);
  const conversation = buildConversation({
    message: parsed.data.message,
    history: parsed.data.conversationHistory,
    fileContext: parsed.data.fileContext,
    filename: parsed.data.filename,
  });

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  // Stop pulling from the provider if the student closes the tab mid-answer —
  // otherwise we keep consuming (and paying for) tokens with nowhere to send them.
  let clientGone = false;
  // (res, not req: the request itself is "closed" as soon as its body has been read.)
  res.on("close", () => { clientGone = true; });
  const shouldStop = () => clientGone || res.writableEnded;

  try {
    const fullContent = await streamFromProvider(
      { provider: config.provider, apiKey: config.apiKey, mode: config.mode },
      systemPrompt,
      conversation,
      (content) => res.write(`data: ${JSON.stringify({ type: "text", content })}\n\n`),
      shouldStop
    );

    // Suggestion extraction only applies to agent mode.
    // In suggestion mode the AI returns plain code blocks for copy/paste — no diff widget.
    if (config.mode === "agent" && !clientGone) {
      const fileContext = parsed.data.fileContext ?? '';
      const filename = parsed.data.filename ?? 'file.py';
      const { text, suggestion, error } = extractSuggestion(fullContent, fileContext, filename);
      if (suggestion) {
        res.write(`data: ${JSON.stringify({ type: "suggestion", suggestion, cleanText: text })}\n\n`);
      } else if (error) {
        // Nothing to accept: the student can ask again without losing a credit.
        await refundCredit();
        const hint = "⚠ Der Vorschlag kam nicht richtig an. Stell deine Frage bitte noch einmal.";
        res.write(`data: ${JSON.stringify({ type: "suggestion", suggestion: null, cleanText: `${text}\n\n${hint}`.trim() })}\n\n`);
      }
    }

    res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);
    res.end();
  } catch (err: unknown) {
    // The student got no usable answer — give the credit back.
    await refundCredit();
    // Provider errors are English and can name the key: they belong in the log, not in the chat.
    console.error("[ai] answer failed:", err);
    if (!res.writableEnded) {
      const content = err instanceof AnswerTooLongError
        ? "\n\n⚠ Die Antwort war zu lang und wurde abgeschnitten. Frag bitte nach einem kleineren Schritt."
        : "\n\n⚠ Die KI antwortet gerade nicht. Versuch es gleich noch einmal oder sag deiner Lehrkraft Bescheid.";
      res.write(`data: ${JSON.stringify({ type: "text", content })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);
      res.end();
    }
  }
});

router.post("/ai/suggestion/accept", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  const parsed = AcceptSuggestionBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [file] = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.id, parsed.data.fileId));

  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  const [currentUser] = await db.select().from(usersTable).where(eq(usersTable.id, req.user.id));
  if (file.userId !== req.user.id && currentUser?.role !== "admin") {
    res.status(403).json({ error: "Access denied" });
    return;
  }

  await collab.write(parsed.data.fileId, parsed.data.newContent);
  const [updated] = await db.select().from(filesTable).where(eq(filesTable.id, parsed.data.fileId));
  if (!updated) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  res.json(AcceptSuggestionResponse.parse(updated));
});

router.post("/ai/suggestion/reject", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  res.json({ success: true });
});

export default router;
