import { ExecutableNode, type NodeContext } from "@dafthunk/runtime";
import type { NodeExecution, NodeType } from "@dafthunk/types";
import { z } from "zod";
import { zodErrorMessage } from "../../utils/zod";
import { projectKey, receipt, request, run } from "./primitive-api";

const detail = run.extend({ output: z.json() });
const unresolved =
  "Could not confirm this run. Check the saved receipt again without resubmitting.";

export class GetRunPrimitiveNode extends ExecutableNode {
  private static readonly inputSchema = z.object({
    secret: z.string().min(1, "Select a project key"),
    receipt,
  });

  public static readonly nodeType: NodeType = {
    id: "get-run-primitive",
    type: "get-run-primitive",
    name: "Get Run (Primitive)",
    description:
      "Check one saved job receipt and read a successful inline result",
    documentation:
      "Use the same project as Submit Job (Primitive). This checks once. If terminal is false, keep the receipt for a later check. A successful run can have no inline output, including after retention expires. This node does not download files.",
    icon: "clipboard-check",
    tags: ["Primitive", "Jobs", "Compute"],
    asTool: false,
    inlinable: false,
    inputs: [
      {
        name: "secret",
        type: "secret",
        description: "Stored project key with read scope",
        required: true,
      },
      {
        name: "receipt",
        type: "json",
        description: "Saved receipt from Submit Job (Primitive)",
        required: true,
      },
    ],
    outputs: [
      {
        name: "status",
        type: "string",
        description: "Current status of this run",
      },
      {
        name: "terminal",
        type: "boolean",
        description:
          "Whether the run has ended, including failure and cancellation",
      },
      {
        name: "hasOutput",
        type: "boolean",
        description: "Whether the run succeeded with a non-null inline result",
      },
      {
        name: "output",
        type: "json",
        description: "Inline JSON when hasOutput is true",
      },
    ],
  };

  public async execute(context: NodeContext): Promise<NodeExecution> {
    const parsed = GetRunPrimitiveNode.inputSchema.safeParse(context.inputs);
    if (!parsed.success)
      return this.createErrorResult(zodErrorMessage(parsed.error));
    const { secret, receipt: saved } = parsed.data;
    const key = await projectKey(context, secret);
    if (!key)
      return this.createErrorResult(
        "Select a stored project key with read scope"
      );

    try {
      const response = await request(key, `runs/${saved.id}`);
      if (response.status !== 200) {
        return this.createErrorResult(
          `Primitive HTTP ${response.status}. ${unresolved}`
        );
      }
      const result = detail.safeParse(await response.json());
      if (
        !result.success ||
        result.data.id !== saved.id ||
        result.data.job !== saved.job ||
        result.data.versionId !== saved.versionId
      )
        return this.createErrorResult(unresolved);
      const { status, output } = result.data;
      const terminal = [
        "succeeded",
        "failed",
        "cancelled",
        "timed_out",
      ].includes(status);
      const hasOutput = status === "succeeded" && output !== null;
      return this.createSuccessResult({
        status,
        terminal,
        hasOutput,
        output: hasOutput ? output : null,
      });
    } catch {
      return this.createErrorResult(unresolved);
    }
  }
}
