// Works out every position again from the ledger, and repairs the ones that are wrong:
//   bun run --cwd apps/indexer rebuild-positions [--check]
// With --check it only says which are wrong, and ends with code 1 if there are any.
import { createDb, type Database, readDbEnv } from "@repo/db";
import { rebuildAll } from "./ledger/rebuild-all";

const USAGE = "Usage: rebuild-positions [--check]";

/** Resolves to the exit code: 0 all right or repaired, 1 wrong positions found, 2 it couldn't run. */
export async function run(
  args: string[],
  db: Database,
  print: (line: string) => void,
): Promise<number> {
  const check = args[0] === "--check";
  if (args.length > (check ? 1 : 0)) {
    print(USAGE);
    return 2;
  }
  const { checked, wrong } = await rebuildAll(db, { check });
  for (const { userId, mint } of wrong) {
    print(`${check ? "Wrong" : "Repaired"}: user ${userId}, token ${mint}`);
  }
  if (wrong.length === 0) {
    print(`${checked} positions checked, all of them right.`);
    return 0;
  }
  if (check) {
    print(
      `${checked} positions checked, ${wrong.length} wrong. Run it again without --check to repair.`,
    );
    return 1;
  }
  print(`${checked} positions checked, ${wrong.length} repaired.`);
  return 0;
}

async function main(): Promise<number> {
  const { DATABASE_URL } = readDbEnv();
  const { db, close } = createDb(DATABASE_URL, { maxConnections: 1 });
  try {
    return await run(Bun.argv.slice(2), db, console.log);
  } finally {
    await close();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    // The message says what to fix; a stack trace would only bury it.
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
