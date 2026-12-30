import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, studentAccountsTable } from "@workspace/db";
import { GetMyProfileResponse } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/users/me", async (req, res): Promise<void> => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  const [user] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, req.user.id));

  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  // Include aiCredits for students
  let aiCredits: number | undefined;
  if (user.role === "student") {
    try {
      const [account] = await db.select().from(studentAccountsTable).where(eq(studentAccountsTable.id, user.id));
      if (account) aiCredits = account.aiCredits;
    } catch {
      // Non-fatal — aiCredits just won't be included
    }
  }

  res.json(GetMyProfileResponse.parse({ ...user, aiCredits }));
});

export default router;
