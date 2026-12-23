import { type NodeContext, RehearsalNodeRegistry } from "@dafthunk/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestNodeRegistry } from "../../__test-stubs__/runtime-harness";
import { GetRunPrimitiveNode } from "./get-run-primitive-node";
import { SubmitJobPrimitiveNode } from "./submit-job-primitive-node";

const options = { id: "test", position: { x: 0, y: 0 } };
const submit = new SubmitJobPrimitiveNode(
  SubmitJobPrimitiveNode.create(options)
);
const check = new GetRunPrimitiveNode(GetRunPrimitiveNode.create(options));
const inputs = {
  secret: "forecast",
  job: "inventory",
  input: { seed: 41, stock: 300, trials: 100000 },
  idempotencyKey: "inventory:2026-12-01",
};
const receipt = {
  id: `run_${"0".repeat(32)}`,
  job: inputs.job,
  versionId: `ver_${"1".repeat(32)}`,
};
const accepted = {
  ...receipt,
  status: "queued",
  statusUrl: `/v1/runs/${receipt.id}`,
  createdAt: "2026-12-01T09:00:00Z",
};
const fetchMock = vi.fn<typeof fetch>();
const getSecret = vi.fn(async (_name: string) => "synthetic");
function context(values: Record<string, unknown>) {
  return { inputs: values, getSecret } as unknown as NodeContext;
}
const lookup = context({ secret: "reader", receipt });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Primitive jobs", () => {
  it("leaves a lost response unresolved and reuses the saved request on an explicit retry", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("synthetic"))
      .mockResolvedValueOnce(Response.json(accepted, { status: 202 }));
    const first = await submit.execute(context(inputs));
    expect(first.status).toBe("error");
    expect(first.error).toContain("same project");
    expect(first.error).not.toContain("synthetic");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const next = await submit.execute(context(inputs));
    expect(next.outputs).toEqual({ receipt, status: "queued" });
    expect(getSecret).toHaveBeenCalledWith("forecast");
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe("https://primitivesystems.dev/v1/jobs/inventory/runs");
      expect(init).toMatchObject({
        method: "POST",
        redirect: "error",
        body: JSON.stringify({ input: inputs.input }),
      });
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer synthetic");
      expect(headers.get("Idempotency-Key")).toBe(inputs.idempotencyKey);
    }
  });

  it("rejects invalid input and missing credentials before making a request", async () => {
    for (const invalid of [
      { job: "../other" },
      { idempotencyKey: "" },
      { input: { note: "é".repeat(131072) } },
    ])
      expect(
        (await submit.execute(context({ ...inputs, ...invalid }))).status
      ).toBe("error");
    expect(getSecret).not.toHaveBeenCalled();
    getSecret.mockRejectedValueOnce(new Error("synthetic"));
    expect((await submit.execute(context(inputs))).status).toBe("error");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [403, "rejected"],
    [409, "conflict"],
    [429, "quota"],
    [503, "unconfirmed"],
  ] as const)("stops after HTTP %s without relaying the response body", async (status, reason) => {
    fetchMock.mockResolvedValueOnce(new Response("synthetic", { status }));
    const result = await submit.execute(context(inputs));
    expect(result.status).toBe("error");
    expect(result.error).toContain(reason);
    expect(result.error).not.toContain("synthetic");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a receipt for a different job without a second submission", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...accepted, job: "other" }, { status: 202 })
    );
    const result = await submit.execute(context(inputs));
    expect(result.error).toContain("unconfirmed");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    "queued",
    "starting",
    "running",
    "retry_wait",
    "cancel_requested",
    "failed",
    "timed_out",
    "cancelled",
    "succeeded",
  ])("uses run status and preserves a false result for %s", async (status) => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...accepted, status, output: false })
    );
    const result = await check.execute(lookup);
    expect(result.outputs).toEqual({
      status,
      terminal: ["succeeded", "failed", "timed_out", "cancelled"].includes(
        status
      ),
      hasOutput: status === "succeeded",
      output: status === "succeeded" ? false : null,
    });
    expect(getSecret).toHaveBeenCalledWith("reader");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      `https://primitivesystems.dev/v1/runs/${receipt.id}`,
      expect.objectContaining({ method: "GET", redirect: "error" })
    );
  });

  it("distinguishes missing output from a different version", async () => {
    const run = { ...accepted, status: "succeeded", output: null };
    fetchMock.mockResolvedValueOnce(Response.json(run));
    expect((await check.execute(lookup)).outputs).toMatchObject({
      terminal: true,
      hasOutput: false,
    });
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...run, versionId: `ver_${"2".repeat(32)}` })
    );
    expect((await check.execute(lookup)).status).toBe("error");
  });

  it("rehearses both operations without resolving secrets or making calls", async () => {
    const inner = new TestNodeRegistry({}, false);
    const rehearsal = new RehearsalNodeRegistry(inner, {});
    for (const implementation of [
      SubmitJobPrimitiveNode,
      GetRunPrimitiveNode,
    ]) {
      inner.registerImplementation(implementation);
      const node = rehearsal.createExecutableNode(
        implementation.create(options)
      );
      const result = await node?.execute(context({ ...inputs, receipt }));
      expect(result).toMatchObject({ status: "completed", usage: 0 });
    }
    expect(getSecret).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
