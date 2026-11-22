/**
 * Process, MongoDB and Redis health readings. Everything here is measured by this process; nothing is estimated.
 * Provider-level metrics (Railway, Vercel, Atlas, R2 bandwidth) are NOT available without provider API tokens.
 */
import v8 from "node:v8";
import mongoose from "mongoose";
import { monitorEventLoopDelay, performance, type IntervalHistogram } from "node:perf_hooks";
import { getRedisClient } from "../../config/redis.js";
import { appCounters, BOOT_AT, INSTANCE_ID } from "./instance.js";

let eld: IntervalHistogram | null = null;
let lastCpu = process.cpuUsage();
let lastCpuAt = performance.now();

export function startSystemSampler(): void {
  if (eld) return;
  eld = monitorEventLoopDelay({ resolution: 20 });
  eld.enable();
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export interface DependencyReading {
  status: "ok" | "down" | "not_configured";
  latencyMs: number | null;
  detail?: string;
}

export async function pingMongo(timeoutMs = 2000): Promise<DependencyReading> {
  const state = mongoose.connection.readyState;
  if (state !== 1 || !mongoose.connection.db) return { status: "down", latencyMs: null, detail: `readyState=${state}` };
  const t0 = performance.now();
  try {
    await withTimeout(mongoose.connection.db.admin().ping(), timeoutMs);
    return { status: "ok", latencyMs: Math.round((performance.now() - t0) * 10) / 10 };
  } catch (e) {
    return { status: "down", latencyMs: null, detail: e instanceof Error ? e.message : "ping failed" };
  }
}

export async function pingRedis(timeoutMs = 1500): Promise<DependencyReading> {
  if (!process.env.REDIS_URL?.trim()) return { status: "not_configured", latencyMs: null };
  const client = getRedisClient();
  if (!client) return { status: "down", latencyMs: null, detail: "client not ready" };
  const t0 = performance.now();
  try {
    await withTimeout(client.ping(), timeoutMs);
    return { status: "ok", latencyMs: Math.round((performance.now() - t0) * 10) / 10 };
  } catch (e) {
    return { status: "down", latencyMs: null, detail: e instanceof Error ? e.message : "ping failed" };
  }
}

export interface ProcessReading {
  instanceId: string;
  bootAt: number;
  uptimeSec: number;
  rssMb: number;
  heapUsedMb: number;
  heapLimitMb: number;
  heapUsedPct: number;
  cpuPercent: number | null;
  eventLoopMeanMs: number;
  eventLoopP99Ms: number;
  eventLoopMaxMs: number;
  nodeVersion: string;
}

/** Reading the event-loop histogram resets it, so each reading covers the time since the previous one. */
export function readProcess(): ProcessReading {
  const mem = process.memoryUsage();
  const heap = v8.getHeapStatistics();
  const now = performance.now();
  const cpu = process.cpuUsage();
  const elapsedUs = (now - lastCpuAt) * 1000;
  const used = cpu.user - lastCpu.user + (cpu.system - lastCpu.system);
  const cpuPercent = elapsedUs > 0 ? Math.round((used / elapsedUs) * 1000) / 10 : null;
  lastCpu = cpu;
  lastCpuAt = now;
  const ns = (v: number) => Math.round((v / 1e6) * 10) / 10;
  const r: ProcessReading = {
    instanceId: INSTANCE_ID,
    bootAt: BOOT_AT,
    uptimeSec: Math.round(process.uptime()),
    rssMb: Math.round(mem.rss / 1048576),
    heapUsedMb: Math.round(mem.heapUsed / 1048576),
    heapLimitMb: Math.round(heap.heap_size_limit / 1048576),
    heapUsedPct: Math.round((mem.heapUsed / heap.heap_size_limit) * 1000) / 10,
    cpuPercent,
    eventLoopMeanMs: eld ? ns(eld.mean || 0) : 0,
    eventLoopP99Ms: eld ? ns(eld.percentile(99) || 0) : 0,
    eventLoopMaxMs: eld ? ns(eld.max || 0) : 0,
    nodeVersion: process.version,
  };
  eld?.reset();
  return r;
}

export function readCounters() {
  return { ...appCounters };
}
