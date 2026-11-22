/**
 * Starts a throw-away local `mongod` for integration tests (no extra npm dependency).
 * Looks for the binary in $MONGOD_BIN, then on PATH. Returns null when none is available,
 * letting suites skip instead of failing on machines without MongoDB installed.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export interface TestMongo {
  uri: string;
  stop: () => Promise<void>;
}

export function findMongod(): string | null {
  const fromEnv = process.env.MONGOD_BIN;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const which = spawnSync(process.platform === "win32" ? "where" : "which", ["mongod"], { encoding: "utf8" });
  const found = which.status === 0 ? which.stdout.split(/\r?\n/)[0]?.trim() : "";
  return found || null;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

export async function startTestMongo(): Promise<TestMongo | null> {
  const bin = findMongod();
  if (!bin) return null;
  const dbPath = fs.mkdtempSync(path.join(os.tmpdir(), "funt-mongo-test-"));
  const port = await freePort();
  const child: ChildProcess = spawn(bin, ["--dbpath", dbPath, "--port", String(port), "--bind_ip", "127.0.0.1", "--nounixsocket"], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("mongod did not start within 30s")), 30_000);
    const onData = (buf: Buffer) => {
      if (buf.toString().includes("Waiting for connections")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`mongod exited early (${code})`));
    });
  });

  return {
    uri: `mongodb://127.0.0.1:${port}/funt_test`,
    stop: async () => {
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 5000).unref();
      });
      fs.rmSync(dbPath, { recursive: true, force: true });
    },
  };
}
