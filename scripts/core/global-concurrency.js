import { AsyncLocalStorage } from "node:async_hooks";
import { watch } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_RETRY_MS = 500;
const permitContext = new AsyncLocalStorage();
let coordinator;

export function globalConcurrencyConfig(env = process.env) {
  const directory = env.SHOTFUN_GLOBAL_CONCURRENCY_DIR?.trim();
  if (!directory) return null;

  const limit = Number(env.SHOTFUN_GLOBAL_CONCURRENCY_LIMIT);
  const owner = env.SHOTFUN_GLOBAL_CONCURRENCY_OWNER?.trim();
  if (!Number.isInteger(limit) || limit < 1 || !owner) {
    throw new Error("ShotFun global concurrency environment is incomplete.");
  }

  return { directory: path.resolve(directory), limit, owner };
}

export async function runWithGlobalConcurrencyPermit(task) {
  const parentPermit = permitContext.getStore();
  if (parentPermit?.active) return await task();

  const config = globalConcurrencyConfig();
  if (!config) return await task();

  coordinator ??= new FilePermitCoordinator(config);
  const activeCoordinator = coordinator;
  const release = await activeCoordinator.acquire();
  const currentPermit = { active: true };
  try {
    return await permitContext.run(currentPermit, task);
  } finally {
    currentPermit.active = false;
    await release();
    activeCoordinator.notifyReleased();
  }
}

class FilePermitCoordinator {
  constructor(config) {
    this.config = config;
    this.queue = [];
    this.draining = false;
    this.watcher = undefined;
    this.retryTimer = undefined;
  }

  acquire() {
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      void this.drain();
    });
  }

  notifyReleased() {
    if (this.queue.length > 0) this.scheduleDrain(0);
  }

  scheduleDrain(delayMs = DEFAULT_RETRY_MS + Math.floor(Math.random() * 250)) {
    if (this.retryTimer !== undefined || this.queue.length === 0) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.drain();
    }, delayMs);
  }

  ensureWatcher() {
    if (this.watcher) return;
    try {
      this.watcher = watch(this.config.directory, { persistent: false }, () =>
        this.scheduleDrain(0),
      );
      this.watcher.on("error", () => {
        this.watcher?.close();
        this.watcher = undefined;
        this.scheduleDrain();
      });
    } catch {
      this.scheduleDrain();
    }
  }

  stopWaiting() {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  async drain() {
    if (this.draining || this.queue.length === 0) return;
    this.draining = true;
    try {
      const release = await tryAcquireSlot(this.config);
      if (!release) {
        this.ensureWatcher();
        this.scheduleDrain();
        return;
      }
      const waiter = this.queue.shift();
      if (!waiter) {
        await release();
        this.stopWaiting();
        return;
      }
      waiter.resolve(release);
      if (this.queue.length > 0) this.scheduleDrain(0);
      else this.stopWaiting();
    } catch (error) {
      this.stopWaiting();
      this.queue.splice(0).forEach(({ reject }) => reject(error));
    } finally {
      this.draining = false;
    }
  }

  reset(error = new Error("Global concurrency coordinator reset")) {
    this.stopWaiting();
    this.queue.splice(0).forEach(({ reject }) => reject(error));
  }
}

async function tryAcquireSlot(config, writeLease = writeFile) {
  const directoryStat = await stat(config.directory);
  if (!directoryStat.isDirectory()) {
    throw new Error(
      `ShotFun global concurrency path is not a directory: ${config.directory}`,
    );
  }

  const start = Math.floor(Math.random() * config.limit);
  for (let offset = 0; offset < config.limit; offset += 1) {
    const index = (start + offset) % config.limit;
    const slot = path.join(
      config.directory,
      `slot-${String(index).padStart(2, "0")}`,
    );
    try {
      await mkdir(slot);
    } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }

    try {
      await writeLease(
        path.join(slot, "lease.json"),
        `${JSON.stringify({ owner: config.owner, pid: process.pid, acquiredAt: new Date().toISOString() })}\n`,
        "utf8",
      );
    } catch (error) {
      await rm(slot, { recursive: true, force: true });
      throw error;
    }

    let released = false;
    return async () => {
      if (released) return;
      await rm(slot, { recursive: true, force: true });
      released = true;
    };
  }
  return null;
}

export function resetGlobalConcurrencyForTest() {
  coordinator?.reset();
  coordinator = undefined;
}

export function globalConcurrencyStateForTest() {
  const config = globalConcurrencyConfig();
  return {
    enabled: Boolean(config),
    queued: coordinator?.queue.length ?? 0,
  };
}

export async function tryAcquireGlobalConcurrencySlotForTest(
  config,
  writeLease,
) {
  return await tryAcquireSlot(config, writeLease);
}
