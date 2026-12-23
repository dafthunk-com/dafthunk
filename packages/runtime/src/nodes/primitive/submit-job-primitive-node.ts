import { ExecutableNode, type NodeContext } from "@dafthunk/runtime";
import type { NodeExecution, NodeType } from "@dafthunk/types";
import { z } from "zod";
import { zodErrorMessage } from "../../utils/zod";
import { jobName, projectKey, request, run } from "./primitive-api";

const uncertain =
  "Submission unconfirmed. Recover only with the same project, job, input and idempotency key.";

export class SubmitJobPrimitiveNode extends ExecutableNode {
  private static readonly inputSchema = z.object({
    secret: z.string().min(1, "Select a project key"),
    job: jobName,
    input: z.record(z.string(), z.json()),
    idempotencyKey: z
      .string()
      .regex(/^[A-Za-z0-9_.:/-]{1,128}$/, "Invalid idempotency key"),
  });

  public static readonly nodeType: NodeType = {
    id: "submit-job-primitive",
    type: "submit-job-primitive",
    name: "Submit Job (Primitive)",
    description:
      "Start a deployed TypeScript calculation and return its receipt without waiting",
    documentation:
      "Uses project credit. Before submitting a forecast, save a unique idempotency key with the project, job and input. Keep the receipt for Get Run (Primitive). If the response is lost, recover it only by repeating that exact request with its saved key.",
    icon: "send",
    tags: ["Primitive", "Jobs", "Compute"],
    asTool: false,
    inlinable: false,
    inputs: [
      {
        name: "secret",
        type: "secret",
        description: "Stored project key with run scope",
        required: true,
      },
      {
        name: "job",
        type: "string",
        description: "Name of the deployed job",
        required: true,
      },
      {
        name: "input",
        type: "json",
        description:
          "Non-sensitive JSON object matching the active job version, up to 256 KiB",
        required: true,
      },
      {
        name: "idempotencyKey",
        type: "string",
        description:
          "Stable request key, reused only for this exact submission",
        required: true,
      },
    ],
    outputs: [
      {
        name: "receipt",
        type: "json",
        description:
          "Save the run ID, job and version together for Get Run (Primitive)",
      },
      {
        name: "status",
        type: "string",
        description: "Run status at receipt time",
      },
    ],
  };

  public async execute(context: NodeContext): Promise<NodeExecution> {
    const parsed = SubmitJobPrimitiveNode.inputSchema.safeParse(context.inputs);
    if (!parsed.success)
      return this.createErrorResult(zodErrorMessage(parsed.error));
    const { secret, job, input, idempotencyKey } = parsed.data;
    if (new TextEncoder().encode(JSON.stringify(input)).length > 262144) {
      return this.createErrorResult("Job input exceeds 256 KiB");
    }
    const key = await projectKey(context, secret);
    if (!key)
      return this.createErrorResult(
        "Select a stored project key with run scope"
      );

    try {
      const response = await request(key, `jobs/${job}/runs`, {
        body: JSON.stringify({ input }),
        idempotencyKey,
      });
      if (response.status === 409) {
        return this.createErrorResult(
          "Submission conflict. Reconcile the original request and its saved key."
        );
      }
      if (response.status === 429) {
        return this.createErrorResult(
          "Limit reached (HTTP 429). Check credit, quota and rate limits before retrying with the same project, job, input and key."
        );
      }
      if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 408
      ) {
        return this.createErrorResult(
          `Request rejected (HTTP ${response.status}). Check the project, job and input. Reconcile any earlier lost reply with its original key.`
        );
      }
      if (response.status !== 202) {
        return this.createErrorResult(
          `Primitive HTTP ${response.status}. ${uncertain}`
        );
      }
      const result = run.safeParse(await response.json());
      if (!result.success || result.data.job !== job)
        return this.createErrorResult(uncertain);
      const { id, versionId, status } = result.data;
      return this.createSuccessResult({
        receipt: { id, job, versionId },
        status,
      });
    } catch {
      return this.createErrorResult(uncertain);
    }
  }
}
