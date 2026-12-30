import { db, aiConfigTable, type AiConfig } from "@workspace/db";

/** The one row with the AI settings. Created on first use, also when several people come at once. */
export async function getAiConfig(): Promise<AiConfig> {
  const read = () => db.select().from(aiConfigTable).orderBy(aiConfigTable.id).limit(1);
  let [config] = await read();
  if (!config) {
    await db.insert(aiConfigTable).values({ id: 1 }).onConflictDoNothing();
    [config] = await read();
  }
  return config;
}
