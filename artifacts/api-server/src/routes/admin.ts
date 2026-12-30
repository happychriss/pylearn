import { Router, type IRouter } from "express";
import { and, eq, ne, sql } from "drizzle-orm";
import { PYLEARN_LIBRARY_REFERENCE } from "../lib/pylearn-ref";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { createSession, SESSION_TTL, STUDENT_SESSION_COOKIE, type SessionData } from "../lib/auth";

const IS_LOCAL_AUTH = process.env.LOCAL_AUTH === "true";
const IS_SECURE = process.env.NODE_ENV === "production" && !IS_LOCAL_AUTH;
const TEACHER_DEMO_NAME = "Lehrkraft";
import * as fs from "fs";
import * as path from "path";
import { UPLOAD_BASE } from "../lib/adventureStorage";
import { withLiveText } from "../lib/collab";
import { db, usersTable, aiConfigTable, helpRequestsTable, filesTable, studentAccountsTable, sessionsTable, cheatSheetsTable } from "@workspace/db";
import {
  ListStudentsResponse,
  GetAiConfigResponse,
  UpdateAiConfigBody,
  UpdateAiConfigResponse,
  CreateStudentAccountBody,
  CreateStudentGroupBody,
  ListStudentAccountsResponse,
  ToggleStudentPauseBody,
  SetStudentCreditsBody,
  UpdateStudentCreditsBody,
} from "@workspace/api-zod";
import { onlineUsers } from "../lib/wsState";
import { closeUserConnections, broadcastToStudents } from "../lib/websocket";
import { requireAdmin } from "../middlewares/requireAdmin";
import { getAiConfig } from "../lib/ai-config";
import { syncTeacherLibrary, TEACHER_DEMO_ID } from "../lib/teacher-library";
import { generateLoginNames } from "../lib/login-names";

const router: IRouter = Router();

/** Invalidates all active sessions for a given student (e.g. on pause or delete). */
async function invalidateStudentSessions(studentId: string): Promise<void> {
  const allSessions = await db.select().from(sessionsTable);
  for (const session of allSessions) {
    const sess = session.sess as unknown as { user?: { id?: string } };
    if (sess?.user?.id === studentId) {
      await db.delete(sessionsTable).where(eq(sessionsTable.sid, session.sid));
    }
  }
}

function generatePin(): string {
  return String(crypto.randomInt(100000, 1000000));
}

router.get("/admin/workspace/:studentId", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const studentFiles = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.userId, req.params.studentId));

  res.json(withLiveText(studentFiles));
});

router.get("/admin/class-roster", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const students = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.role, "student"));

  const activeHelp = await db
    .select()
    .from(helpRequestsTable)
    .where(eq(helpRequestsTable.status, "active"));

  const helpUserIds = new Set(activeHelp.map((h) => h.userId));

  const result = students.map((s) => ({
    id: s.id,
    firstName: s.firstName,
    lastName: s.lastName,
    profileImageUrl: s.profileImageUrl,
    role: s.role,
    isOnline: onlineUsers.has(s.id),
    hasHelpRequest: helpUserIds.has(s.id),
  }));

  res.json(ListStudentsResponse.parse(result));
});

router.post("/admin/students", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const parsed = CreateStudentAccountBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { displayName } = parsed.data;
  const pin = generatePin();
  const pinHash = await bcrypt.hash(pin, 10);
  const id = crypto.randomUUID();

  const account = await db.transaction(async (tx) => {
    await tx.insert(usersTable).values({
      id,
      firstName: displayName,
      role: "student",
    });

    await tx.insert(studentAccountsTable).values({
      id,
      displayName,
      pinHash,
      pinPlain: pin,
      createdByAdminId: req.user!.id,
    });

    const [created] = await tx
      .select()
      .from(studentAccountsTable)
      .where(eq(studentAccountsTable.id, id));

    return created;
  });

  res.status(201).json({
    id: account.id,
    displayName: account.displayName,
    pin,
    createdAt: account.createdAt,
  });
});

router.post("/admin/student-groups", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const parsed = CreateStudentGroupBody.safeParse(req.body);
  const groupName = parsed.success ? parsed.data.name.trim() : "";
  // The generated schema does not check for whole numbers.
  if (!parsed.success || !groupName || !Number.isInteger(parsed.data.count) || !Number.isInteger(parsed.data.aiCredits)) {
    res.status(400).json({ error: parsed.success ? "name and whole numbers are required" : parsed.error.message });
    return;
  }

  // Hash before the transaction: it is slow and must not hold the lock.
  // One at a time, so running programs are not starved of CPU.
  const credentials: { id: string; pin: string; pinHash: string }[] = [];
  for (let i = 0; i < parsed.data.count; i++) {
    const pin = generatePin();
    credentials.push({ id: crypto.randomUUID(), pin, pinHash: await bcrypt.hash(pin, 10) });
  }

  const created = await db.transaction(async (tx) => {
    // Overlapping requests (double click, two tabs) must not create the group twice.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('student-groups'))`);
    const existing = await tx
      .select({ displayName: studentAccountsTable.displayName, groupName: studentAccountsTable.groupName })
      .from(studentAccountsTable);
    if (existing.some((a) => a.groupName?.toLowerCase() === groupName.toLowerCase())) return null;

    const names = generateLoginNames(parsed.data.count, existing.map((a) => a.displayName));
    const accounts = credentials.map((c, i) => ({ ...c, displayName: names[i] }));

    await tx.insert(usersTable).values(
      accounts.map((a) => ({ id: a.id, firstName: a.displayName, role: "student" })),
    );
    const rows = await tx.insert(studentAccountsTable).values(
      accounts.map((a) => ({
        id: a.id,
        displayName: a.displayName,
        groupName,
        pinHash: a.pinHash,
        pinPlain: a.pin,
        aiCredits: parsed.data.aiCredits,
        createdByAdminId: req.user!.id,
      })),
    ).returning();
    return rows.map((r) => ({ id: r.id, displayName: r.displayName, pin: r.pinPlain, createdAt: r.createdAt }));
  });

  if (!created) {
    res.status(409).json({ error: "A group with this name already exists" });
    return;
  }
  res.status(201).json({ name: groupName, students: created });
});

router.get("/admin/students", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const accounts = await db.select().from(studentAccountsTable);

  const activeHelp = await db
    .select()
    .from(helpRequestsTable)
    .where(eq(helpRequestsTable.status, "active"));

  const helpUserIds = new Set(activeHelp.map((h) => h.userId));

  const result = accounts.map((a) => ({
    id: a.id,
    displayName: a.displayName,
    groupName: a.groupName,
    pin: a.pinPlain,
    isPaused: a.isPaused,
    aiCredits: a.aiCredits,
    createdAt: a.createdAt,
    isOnline: onlineUsers.has(a.id),
    hasHelpRequest: helpUserIds.has(a.id),
  }));

  res.json(ListStudentAccountsResponse.parse(result));
});

router.patch("/admin/students/:id", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const parsed = ToggleStudentPauseBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { isPaused } = parsed.data;
  const studentId = req.params.id;

  const [account] = await db
    .select()
    .from(studentAccountsTable)
    .where(eq(studentAccountsTable.id, studentId));

  if (!account) {
    res.status(404).json({ error: "Student not found" });
    return;
  }

  await db
    .update(studentAccountsTable)
    .set({ isPaused })
    .where(eq(studentAccountsTable.id, studentId));

  if (isPaused) {
    closeUserConnections(studentId, "paused");
    await invalidateStudentSessions(studentId);
  }

  const activeHelp = await db
    .select()
    .from(helpRequestsTable)
    .where(eq(helpRequestsTable.status, "active"));
  const helpUserIds = new Set(activeHelp.map((h) => h.userId));

  res.json({
    id: studentId,
    displayName: account.displayName,
    isPaused,
    createdAt: account.createdAt,
    isOnline: onlineUsers.has(studentId),
    hasHelpRequest: helpUserIds.has(studentId),
  });
});

router.delete("/admin/students/:id", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const studentId = req.params.id;
  if (studentId === TEACHER_DEMO_ID) {
    res.status(400).json({ error: "This is the teacher's own workspace" });
    return;
  }

  const [account] = await db
    .select()
    .from(studentAccountsTable)
    .where(eq(studentAccountsTable.id, studentId));

  if (!account) {
    res.status(404).json({ error: "Student not found" });
    return;
  }

  closeUserConnections(studentId, "deleted");
  await invalidateStudentSessions(studentId);

  await db.transaction(async (tx) => {
    await tx.delete(filesTable).where(eq(filesTable.userId, studentId));
    await tx.delete(helpRequestsTable).where(eq(helpRequestsTable.userId, studentId));
    await tx.delete(studentAccountsTable).where(eq(studentAccountsTable.id, studentId));
    await tx.delete(usersTable).where(eq(usersTable.id, studentId));
  });

  // The account's id came from the database above, so it is safe as a folder name.
  await fs.promises.rm(path.join(UPLOAD_BASE, studentId), { recursive: true, force: true }).catch((err) => {
    console.error("[admin] could not delete a student's pictures:", err);
  });

  res.json({ success: true });
});

router.patch("/admin/student-credits", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const parsed = SetStudentCreditsBody.safeParse(req.body);
  if (!parsed.success || !Number.isInteger(parsed.data.aiCredits)) {
    res.status(400).json({ error: "scope and a whole number of credits from 0 to 100 are required" });
    return;
  }
  const { scope, groupName, aiCredits } = parsed.data;
  if (scope === "group" && !groupName) {
    res.status(400).json({ error: "groupName is required for a group" });
    return;
  }

  // One statement, so either every account gets the new value or none does.
  const isStudent = ne(studentAccountsTable.id, TEACHER_DEMO_ID);
  const updated = await db
    .update(studentAccountsTable)
    .set({ aiCredits })
    .where(scope === "group" ? and(isStudent, eq(studentAccountsTable.groupName, groupName!)) : isStudent)
    .returning({ id: studentAccountsTable.id });

  if (updated.length === 0) {
    res.status(404).json({ error: "No student accounts found" });
    return;
  }

  // Students with no credits left have a locked chat input until they reload the number.
  broadcastToStudents({ type: "credits-changed" });
  res.json({ updated: updated.length, aiCredits });
});

router.patch("/admin/students/:id/credits", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const studentId = req.params.id;
  const parsed = UpdateStudentCreditsBody.safeParse(req.body);
  if (!parsed.success || !Number.isInteger(parsed.data.aiCredits)) {
    res.status(400).json({ error: "aiCredits must be a whole number from 0 to 100" });
    return;
  }
  const { aiCredits } = parsed.data;

  const [account] = await db
    .select()
    .from(studentAccountsTable)
    .where(eq(studentAccountsTable.id, studentId));

  if (!account) {
    res.status(404).json({ error: "Student not found" });
    return;
  }

  await db
    .update(studentAccountsTable)
    .set({ aiCredits })
    .where(eq(studentAccountsTable.id, studentId));

  broadcastToStudents({ type: "credits-changed" });
  res.json({ id: studentId, aiCredits });
});

router.get("/admin/ai-library-ref", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  res.json({ content: PYLEARN_LIBRARY_REFERENCE });
});

/** Shown as set only while it works: a key typed into the dashboard is gone after a restart. */
function maskedKey(config: { apiKey: string | null }): string | null {
  const key = config.apiKey?.startsWith("ENV:") ? process.env[config.apiKey.slice(4)] : config.apiKey;
  return key ? "********" : null;
}

router.get("/admin/ai-config", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const config = await getAiConfig();

  const safeConfig = { ...config, apiKey: maskedKey(config) };
  res.json(GetAiConfigResponse.parse(safeConfig));
});

router.put("/admin/ai-config", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const parsed = UpdateAiConfigBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const config = await getAiConfig();

  const updateData: Record<string, string> = {};
  if (parsed.data.provider !== undefined) updateData.provider = parsed.data.provider;
  if (parsed.data.mode !== undefined) updateData.mode = parsed.data.mode;
  if (parsed.data.provider !== undefined && parsed.data.provider !== config.provider) {
    // Every provider has a key of its own. Never send the old provider's key to the new one.
    updateData.apiKey = `ENV:AI_API_KEY_${parsed.data.provider.toUpperCase()}`;
  }
  if (parsed.data.apiKey) {
    if (!parsed.data.apiKey.startsWith("ENV:")) {
      const envName = `AI_API_KEY_${(parsed.data.provider || config.provider).toUpperCase()}`;
      process.env[envName] = parsed.data.apiKey;
      updateData.apiKey = `ENV:${envName}`;
    } else {
      updateData.apiKey = parsed.data.apiKey;
    }
  }
  if (parsed.data.suggestionSystemPrompt !== undefined) updateData.suggestionSystemPrompt = parsed.data.suggestionSystemPrompt;
  if (parsed.data.agentSystemPrompt !== undefined) updateData.agentSystemPrompt = parsed.data.agentSystemPrompt;
  if (parsed.data.offSystemPrompt !== undefined) updateData.offSystemPrompt = parsed.data.offSystemPrompt;
  if (parsed.data.chatSystemPrompt !== undefined) updateData.chatSystemPrompt = parsed.data.chatSystemPrompt;

  const modeChanged = parsed.data.mode !== undefined && parsed.data.mode !== config.mode;

  const [updated] = await db
    .update(aiConfigTable)
    .set(updateData)
    .where(eq(aiConfigTable.id, config.id))
    .returning();

  if (modeChanged) {
    broadcastToStudents({ type: "ai-mode-changed", mode: updated.mode });
  }

  const safeUpdated = { ...updated, apiKey: maskedKey(updated) };
  res.json(UpdateAiConfigResponse.parse(safeUpdated));
});

// ── Cheat Sheets ──────────────────────────────────────────────────────────────

router.get("/admin/cheatsheets", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const sheets = await db.select().from(cheatSheetsTable).orderBy(cheatSheetsTable.sortOrder, cheatSheetsTable.id);
  res.json(sheets);
});

router.post("/admin/cheatsheets", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const { title, icon, content, isActive, sortOrder } = req.body;
  if (!title?.trim()) { res.status(400).json({ error: "title required" }); return; }
  const [sheet] = await db.insert(cheatSheetsTable).values({
    title: title.trim(), icon: icon ?? "📄", content: content ?? "", isActive: isActive ?? false, sortOrder: sortOrder ?? 0,
  }).returning();
  res.status(201).json(sheet);
});

router.put("/admin/cheatsheets/:id", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const id = parseInt(req.params.id);
  const { title, icon, content, isActive, sortOrder } = req.body;
  const update: Record<string, unknown> = {};
  if (title !== undefined) update.title = title.trim();
  if (icon !== undefined) update.icon = icon;
  if (content !== undefined) update.content = content;
  if (isActive !== undefined) update.isActive = isActive;
  if (sortOrder !== undefined) update.sortOrder = sortOrder;
  const [sheet] = await db.update(cheatSheetsTable).set(update).where(eq(cheatSheetsTable.id, id)).returning();
  if (!sheet) { res.status(404).json({ error: "Not found" }); return; }
  broadcastToStudents({ type: "cheatsheet-updated" });
  res.json(sheet);
});

router.delete("/admin/cheatsheets/:id", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const id = parseInt(req.params.id);
  await db.delete(cheatSheetsTable).where(eq(cheatSheetsTable.id, id));
  broadcastToStudents({ type: "cheatsheet-updated" });
  res.json({ success: true });
});

router.post("/admin/cheatsheets/:id/toggle", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const id = parseInt(req.params.id);
  const [current] = await db.select().from(cheatSheetsTable).where(eq(cheatSheetsTable.id, id));
  if (!current) { res.status(404).json({ error: "Not found" }); return; }
  const [sheet] = await db.update(cheatSheetsTable).set({ isActive: !current.isActive }).where(eq(cheatSheetsTable.id, id)).returning();
  broadcastToStudents({ type: "cheatsheet-updated" });
  res.json(sheet);
});

// ── Teacher Demo Workspace ─────────────────────────────────────────────────────

router.post("/admin/demo-workspace/setup", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  // Ensure the teacher-demo user exists
  let [user] = await db.select().from(usersTable).where(eq(usersTable.id, TEACHER_DEMO_ID));
  if (!user) {
    [user] = await db.insert(usersTable).values({
      id: TEACHER_DEMO_ID,
      firstName: TEACHER_DEMO_NAME,
      role: "student",
    }).returning();
  }

  // Ensure the teacher-demo student account exists
  const [account] = await db.select().from(studentAccountsTable).where(eq(studentAccountsTable.id, TEACHER_DEMO_ID));
  if (!account) {
    const pin = generatePin();
    const pinHash = await bcrypt.hash(pin, 10);
    await db.insert(studentAccountsTable).values({
      id: TEACHER_DEMO_ID,
      displayName: TEACHER_DEMO_NAME,
      pinHash,
      pinPlain: pin,
      isPaused: false,
      aiCredits: 999,
      createdByAdminId: req.user!.id,
    });
  }

  // Bring in every library program and prompt. If this fails, the workspace still
  // opens with the files it already has.
  try {
    await syncTeacherLibrary();
  } catch (err) {
    console.error("[teacher-workspace] library sync failed:", err);
  }

  // Seed a starter file if the library is empty
  const existingFiles = await db.select().from(filesTable).where(eq(filesTable.userId, TEACHER_DEMO_ID));
  if (existingFiles.length === 0) {
    await db.insert(filesTable).values({
      userId: TEACHER_DEMO_ID,
      filename: "demo.py",
      content: "# Demo-Arbeitsbereich\n# Hier kannst du Programme zeigen und ausprobieren\nprint('Hallo zusammen!')\n",
    });
  }

  // Issue a fresh student session for the teacher-demo account
  const sessionData: SessionData = {
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      profileImageUrl: user.profileImageUrl,
    },
    access_token: "teacher-demo-session",
  };

  const sid = await createSession(sessionData);
  res.cookie(STUDENT_SESSION_COOKIE, sid, {
    httpOnly: true,
    secure: IS_SECURE,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL,
  });

  res.json({ userId: TEACHER_DEMO_ID });
});

export default router;
