/**
 * Creates isolated accounts and one demo batch for load testing, or removes them again.
 *
 *   LOAD_SEED_CONFIRM=1 LOAD_TEST_PASSWORD='...' npm run seed:loadtest --workspace=@funt-platform/backend -- --count 50 --csv tests/load/accounts.csv
 *   LOAD_SEED_CONFIRM=1 npm run seed:loadtest --workspace=@funt-platform/backend -- --cleanup
 *
 * Safety:
 *  - never runs with NODE_ENV=production and always needs LOAD_SEED_CONFIRM=1,
 *  - everything it creates is prefixed ("loadtest", "LOADTEST") and cleanup only matches that prefix,
 *  - the demo course is free, so no payment or email flows are involved.
 * Point MONGO_URI at a STAGING (or local) database only.
 */
import "dotenv/config";
import fs from "node:fs";
import mongoose from "mongoose";
import { UserModel } from "../models/User.model.js";
import { BatchModel } from "../models/Batch.model.js";
import { EnrollmentModel } from "../models/Enrollment.model.js";
import { hashPassword } from "../services/auth.service.js";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run with NODE_ENV=production.");
  if (process.env.LOAD_SEED_CONFIRM !== "1") throw new Error("Set LOAD_SEED_CONFIRM=1 to confirm you are pointing at a staging or local database.");
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is required.");
  await mongoose.connect(uri);

  if (flag("cleanup")) {
    const users = await UserModel.find({ username: /^loadtest\d+$/ }).select("_id").lean().exec();
    const ids = users.map((u) => String(u._id));
    const batches = await BatchModel.find({ name: /^LOADTEST /, }).select("_id").lean().exec();
    const e = await EnrollmentModel.deleteMany({ $or: [{ studentId: { $in: ids } }, { batchId: { $in: batches.map((b) => String(b._id)) } }] }).exec();
    const b = await BatchModel.deleteMany({ name: /^LOADTEST / }).exec();
    const u = await UserModel.deleteMany({ username: /^loadtest\d+$/ }).exec();
    console.log(`Removed ${u.deletedCount} users, ${b.deletedCount} batches, ${e.deletedCount} enrollments.`);
    return;
  }

  const count = Math.min(2000, Math.max(1, Number(arg("count") ?? 20)));
  const password = process.env.LOAD_TEST_PASSWORD;
  if (!password || password.length < 12) throw new Error("LOAD_TEST_PASSWORD (12+ characters) is required.");
  const passwordHash = await hashPassword(password);

  let batch = await BatchModel.findOne({ name: "LOADTEST BATCH" }).lean().exec();
  if (!batch) {
    const moduleCount = 6;
    const res = await BatchModel.collection.insertOne({
      name: "LOADTEST BATCH",
      trainerId: "loadtest-trainer",
      moderatorIds: [],
      startDate: new Date(),
      status: "ACTIVE",
      visibility: "PRIVATE",
      courseSnapshots: [
        {
          courseId: "LOADTEST-COURSE",
          title: "LOADTEST Course",
          description: "Free demo course used only for load testing.",
          isDemo: true,
          modules: Array.from({ length: moduleCount }, (_, i) => ({
            originalGlobalModuleId: new mongoose.Types.ObjectId().toString(),
            title: `Lesson ${i + 1}`,
            description: "Load test lesson",
            content: "<p>Load test content</p>",
            versionAtSnapshot: 1,
            order: i,
          })),
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    batch = (await BatchModel.findById(res.insertedId).lean().exec())!;
  }
  const batchId = String(batch._id);

  const rows: string[] = ["username,password"];
  let created = 0;
  for (let n = 1; n <= count; n++) {
    const username = `loadtest${String(n).padStart(4, "0")}`;
    rows.push(`${username},${password}`);
    const existing = await UserModel.findOne({ username }).select("_id").lean().exec();
    let studentId: string;
    if (existing) studentId = String(existing._id);
    else {
      const doc = await UserModel.create({ username, name: `Load Test ${n}`, mobile: `70${String(n).padStart(8, "0")}`, roles: ["STUDENT"], status: "ACTIVE", passwordHash });
      studentId = String(doc._id);
      created++;
    }
    await EnrollmentModel.updateOne({ studentId, batchId }, { $setOnInsert: { studentId, batchId, status: "ACTIVE", enrolledAt: new Date() } }, { upsert: true }).exec();
  }
  const csv = arg("csv");
  if (csv) {
    fs.writeFileSync(csv, `${rows.join("\n")}\n`, { mode: 0o600 });
    console.log(`Wrote ${rows.length - 1} accounts to ${csv} (file mode 600). Do not commit it.`);
  }
  console.log(`Created ${created} new users (${count} total ensured), batch ${batchId}.`);
}

main()
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
