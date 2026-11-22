/** Throw-away local redis-server for tests. Returns null when no binary is available so suites can skip. */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import net from "node:net";

export function findRedisServer(): string | null {
  const env = process.env.REDIS_SERVER_BIN;
  if (env) return env;
  const w = spawnSync(process.platform === "win32" ? "where" : "which", ["redis-server"], { encoding: "utf8" });
  return w.status === 0 ? w.stdout.split(/\r?\n/)[0].trim() || null : null;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

export interface TestRedis {
  url: string;
  port: number;
  stop: () => Promise<void>;
  /** Start again on the same port (simulates recovery after an outage). */
  start: () => Promise<void>;
}

export async function startTestRedis(): Promise<TestRedis | null> {
  const bin = findRedisServer();
  if (!bin) return null;
  const port = await freePort();
  let child: ChildProcess | null = null;
  const start = () =>
    new Promise<void>((resolve, reject) => {
      child = spawn(bin, ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"], { stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => reject(new Error("redis-server did not start")), 15_000);
      child.stdout?.on("data", (b: Buffer) => { if (b.toString().includes("Ready to accept connections")) { clearTimeout(timer); resolve(); } });
      child.once("error", (e) => { clearTimeout(timer); reject(e); });
    });
  const stop = () =>
    new Promise<void>((resolve) => {
      if (!child) return resolve();
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
      setTimeout(() => child?.kill("SIGKILL"), 4000).unref();
    });
  await start();
  return { url: `redis://127.0.0.1:${port}`, port, stop, start };
}
