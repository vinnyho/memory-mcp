import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import pg from "pg";
import { MemoryStore } from "./db.js";
import { storeMemory } from "./memory.js";
import { retrieveContext } from "./retrieval.js";
import type { ConflictChecker, Embedder } from "./types.js";
import { MEMORY_TYPES, type MemoryType } from "./types.js";

export interface ServerDeps {
  pool: pg.Pool;
  store: MemoryStore;
  embed: Embedder;
  checkConflict: ConflictChecker;
  similarityThreshold: number;
  maxCandidates: number;
}

function asToolResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function asToolError(err: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `Error: ${err instanceof Error ? err.message : String(err)}`,
      },
    ],
  };
}

export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer({
    name: "developer-memory",
    version: "0.1.0",
  });

  server.registerTool(
    "store_memory",
    {
      title: "Store memory",
      description:
        "Store a new memory about the current project (a decision, tech-stack " +
        "choice, bug fix, current task, etc). If the new fact contradicts an " +
        "older memory, the old one is automatically invalidated and superseded. " +
        "Call this whenever the user states a durable fact about the project or " +
        "changes a previous decision.",
      inputSchema: {
        content: z.string().min(1).describe("The fact to remember"),
        memoryType: z
          .enum(MEMORY_TYPES as [MemoryType, ...MemoryType[]])
          .describe("What kind of fact this is"),
        projectId: z.string().min(1).describe("Project this memory belongs to"),
        filePath: z.string().optional().describe("Specific file, if relevant"),
        functionName: z.string().optional().describe("Specific function, if relevant"),
      },
    },
    async (args) => {
      try {
        const result = await storeMemory(
          {
            store: deps.store,
            embed: deps.embed,
            checkConflict: deps.checkConflict,
            similarityThreshold: deps.similarityThreshold,
            maxCandidates: deps.maxCandidates,
          },
          { ...args, source: "conversation" },
        );
        return asToolResult({
          stored: {
            id: result.memory.id,
            content: result.memory.content,
            memoryType: result.memory.memoryType,
            validFrom: result.memory.validFrom.toISOString(),
          },
          invalidated: result.invalidated.map((inv) => ({
            id: inv.id,
            content: inv.content,
            reason: inv.reason,
          })),
          message:
            result.invalidated.length > 0
              ? `Stored. Detected ${result.invalidated.length} conflicting older memor${result.invalidated.length === 1 ? "y" : "ies"} and invalidated ${result.invalidated.length === 1 ? "it" : "them"}.`
              : "Stored. No conflicts with existing memories.",
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "retrieve_context",
    {
      title: "Retrieve context",
      description:
        "Get the memories most relevant to what you're working on right now. " +
        "Hybrid vector + keyword search over currently-true memories only. " +
        "Call this at the start of a coding session or when you need prior " +
        "decisions, stack choices, or past bug fixes for this project.",
      inputSchema: {
        query: z.string().min(1).describe("What you're working on right now"),
        projectId: z.string().min(1).describe("Project to retrieve memories for"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(10)
          .describe("Max memories to return"),
      },
    },
    async (args) => {
      try {
        const memories = await retrieveContext(
          { pool: deps.pool, embed: deps.embed },
          args.query,
          args.projectId,
          args.limit,
        );
        return asToolResult({
          count: memories.length,
          memories: memories.map((m) => ({
            id: m.id,
            content: m.content,
            memoryType: m.memoryType,
            filePath: m.filePath ?? undefined,
            functionName: m.functionName ?? undefined,
            validFrom: m.validFrom.toISOString(),
          })),
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "query_history",
    {
      title: "Query history",
      description:
        "Point-in-time query: what was true about this project at a specific " +
        "moment? Includes memories that have since been invalidated. Use this " +
        "to answer questions like 'what database were we using in March?'",
      inputSchema: {
        projectId: z.string().min(1).describe("Project to query"),
        pointInTime: z.string().describe("ISO timestamp — what was true at this moment?"),
        query: z.string().optional().describe("Optional topic filter (keyword search)"),
      },
    },
    async (args) => {
      try {
        const at = new Date(args.pointInTime);
        if (Number.isNaN(at.getTime())) {
          throw new Error(`Invalid timestamp: ${args.pointInTime}`);
        }
        const memories = await deps.store.pointInTime(args.projectId, at, args.query);
        return asToolResult({
          pointInTime: at.toISOString(),
          count: memories.length,
          memories: memories.map((m) => ({
            id: m.id,
            content: m.content,
            memoryType: m.memoryType,
            validFrom: m.validFrom.toISOString(),
            validTo: m.validTo?.toISOString() ?? null,
            stillActive: m.validTo === null,
          })),
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "list_conflicts_resolved",
    {
      title: "List resolved conflicts",
      description:
        "Show every conflict resolution for a project: which memories were " +
        "invalidated, what superseded them, and why. Use this to audit how " +
        "the project's facts have changed over time.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project to list conflict resolutions for"),
        since: z
          .string()
          .optional()
          .describe("Optional ISO timestamp — only resolutions after this"),
      },
    },
    async (args) => {
      try {
        let since: Date | undefined;
        if (args.since) {
          since = new Date(args.since);
          if (Number.isNaN(since.getTime())) {
            throw new Error(`Invalid timestamp: ${args.since}`);
          }
        }
        const resolutions = await deps.store.listConflictsResolved(args.projectId, since);
        return asToolResult({
          count: resolutions.length,
          resolutions: resolutions.map((r) => ({
            invalidatedAt: r.invalidatedAt.toISOString(),
            old: { id: r.oldId, content: r.oldContent },
            new: { id: r.newId, content: r.newContent },
            reason: r.reason,
          })),
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  return server;
}
