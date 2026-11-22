import type { Request, Response, NextFunction } from "express";
import { collector } from "../services/analytics/apiMetrics.service.js";
import { routeLabel } from "../services/analytics/apiMetrics.core.js";

/**
 * Measures every request after the response is sent. It never touches the request or response body and does
 * no I/O, so it cannot slow or break a request. The label comes from the matched route template, not the URL.
 */
export function apiMetricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  res.once("finish", () => {
    try {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      collector.record(routeLabel(req.method, req.baseUrl, req.route?.path, req.originalUrl), res.statusCode, ms);
    } catch {
      /* metrics must never throw */
    }
  });
  next();
}
