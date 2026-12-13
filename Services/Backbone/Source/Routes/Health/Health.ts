import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { isReady, runtimeState } from "../../Modules/RuntimeState";
import { Router } from "express";
const App = Router();

const RateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

App.get("/health/check", RateLimiter, async (_Req, Res) => {
  const Start = process.hrtime.bigint();
  let DbStatus = "unknown";
  let DbResponseTime = 0;
  let pingTimeout: ReturnType<typeof setTimeout> | undefined;

  try {
    const DbStart = process.hrtime.bigint();
    if (!isReady(mongoose.connection.readyState) || !mongoose.connection.db) throw new Error("Database connection unavailable");
    await Promise.race([
      mongoose.connection.db.command({ping:1},{timeoutMS:2500}),
      new Promise<never>((_resolve, reject) => {
        pingTimeout = setTimeout(() => reject(new Error("Database ping timed out")), 3000);
      }),
    ]);
    const DbEnd = process.hrtime.bigint();
    DbResponseTime = Number(DbEnd - DbStart) / 1_000_000;
    DbStatus = mongoose.connection.readyState === 1 ? "connected" : "degraded";
  } catch (Error) {
    DbStatus = "down";
  } finally {
    if (pingTimeout) clearTimeout(pingTimeout);
  }

  const End = process.hrtime.bigint();
  const TotalResponseTime = Number(End - Start) / 1_000_000;

  const Status = DbStatus === "connected" ? "healthy" : DbStatus === "degraded" ? "degraded" : "unhealthy";

  Res.status(Status === "healthy" ? 200 : 503).json({
    status: Status,
    timestamp: new Date().toISOString(),
    responseTime: `${TotalResponseTime.toFixed(2)}ms`,
    services: {
      database: {
        status: DbStatus,
        responseTime: `${DbResponseTime.toFixed(2)}ms`,
        readyState: mongoose.connection.readyState,
      },
    },
    phase: runtimeState.phase,
    uptime: process.uptime(),
    memory: {
      used: `${(process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2)}MB`,
      total: `${(process.memoryUsage().heapTotal / 1024 / 1024).toFixed(2)}MB`,
    },
  });
});

export default {
  App,
  DefaultAPI: "/api",
};
