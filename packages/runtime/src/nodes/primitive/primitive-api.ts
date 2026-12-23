import type { NodeContext } from "@dafthunk/runtime";
import { z } from "zod";

export const jobName = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,62}$/, "Invalid job name");
export const receipt = z.object({
  id: z.string().regex(/^run_[a-f0-9]{32}$/),
  job: jobName,
  versionId: z.string().regex(/^[a-z]+_[a-f0-9]{32}$/),
});

export const run = receipt.extend({
  status: z.enum([
    "queued",
    "starting",
    "running",
    "retry_wait",
    "cancel_requested",
    "succeeded",
    "cancelled",
    "failed",
    "timed_out",
  ]),
});

export async function projectKey(context: NodeContext, name: string) {
  try {
    const key = await context.getSecret?.(name);
    return typeof key === "string" && key.length > 0 ? key : undefined;
  } catch {
    return undefined;
  }
}

// Build the URL from a validated job name or run ID. Never follow a receipt URL.
export function request(
  key: string,
  path: string,
  submission?: {
    body: string;
    idempotencyKey: string;
  }
) {
  const headers = new Headers({
    Accept: "application/json",
    Authorization: `Bearer ${key}`,
  });
  if (submission) {
    headers.set("Content-Type", "application/json");
    headers.set("Idempotency-Key", submission.idempotencyKey);
  }
  return fetch(`https://primitivesystems.dev/v1/${path}`, {
    method: submission ? "POST" : "GET",
    body: submission?.body,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
}
