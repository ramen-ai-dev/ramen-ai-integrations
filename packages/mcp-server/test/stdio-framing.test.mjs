import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(HERE, "../dist/index.js");

function runStdioSession(requests, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN_PATH], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH ?? "",
        ...envOverrides,
      },
    });

    let rawStdout = "";
    let rawStderr = "";
    const parsedFrames = [];
    const expectedIds = new Set(
      requests.filter((r) => r.id !== undefined).map((r) => r.id),
    );
    const receivedIds = new Set();

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error(
          `Stdio session timed out. stdout=${JSON.stringify(rawStdout)} stderr=${JSON.stringify(rawStderr)}`,
        ),
      );
    }, 10_000);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    let buffer = "";
    child.stdout.on("data", (chunk) => {
      rawStdout += chunk;
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.length) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch (err) {
          clearTimeout(timer);
          child.kill("SIGKILL");
          reject(
            new Error(
              `Non-JSON-RPC stdout pollution detected: ${JSON.stringify(line)} (${err})`,
            ),
          );
          return;
        }
        parsedFrames.push(frame);
        if (frame.id !== undefined) {
          receivedIds.add(frame.id);
        }
        if (receivedIds.size === expectedIds.size) {
          child.stdin.end();
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      rawStderr += chunk;
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (buffer.trim().length > 0) {
        reject(new Error(`Trailing non-newline stdout bytes: ${JSON.stringify(buffer)}`));
        return;
      }
      resolve({ code, parsedFrames, rawStdout, rawStderr });
    });

    for (const msg of requests) {
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    }
  });
}

describe("Built dist/index.js stdio framing and zero stdout pollution", () => {
  it("speaks strict newline-delimited JSON-RPC over stdout with zero pollution and zero secret leaks", async () => {
    const dummySecret = "ramen_ak_sentinel_must_never_leak_9988";
    const { code, parsedFrames, rawStdout, rawStderr } = await runStdioSession(
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "stdio-test", version: "0.1.0" },
          },
        },
        {
          jsonrpc: "2.0",
          method: "notifications/initialized",
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "ramen_list_verticals",
            arguments: { vertical: "healthcare" },
          },
        },
      ],
      { RAMEN_API_KEY: dummySecret },
    );

    assert.equal(code, 0);
    assert.equal(parsedFrames.length, 3);
    assert.equal(rawStdout.includes(dummySecret), false);
    assert.equal(rawStderr.includes(dummySecret), false);

    const initFrame = parsedFrames.find((f) => f.id === 1);
    assert.equal(initFrame.result.serverInfo.name, "@ramen-ai/mcp-server");
    assert.equal(initFrame.result.serverInfo.version, "0.1.0");

    const listFrame = parsedFrames.find((f) => f.id === 2);
    assert.equal(listFrame.result.tools.length, 5);

    const verticalsFrame = parsedFrames.find((f) => f.id === 3);
    const parsedBody = JSON.parse(verticalsFrame.result.content[0].text);
    assert.equal(parsedBody.vertical_count, 1);
    assert.equal(parsedBody.verticals[0].vertical, "healthcare");
  });

  it("fails closed on keyless ramen_evaluate_action over real stdio without polluting stdout", async () => {
    const { code, parsedFrames } = await runStdioSession([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "stdio-test", version: "0.1.0" },
        },
      },
      {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "ramen_evaluate_action",
          arguments: {
            bundle_id: "ramen__shield_core_it",
            action: "echo hello",
          },
        },
      },
    ]);

    assert.equal(code, 0);
    const evalFrame = parsedFrames.find((f) => f.id === 2);
    assert.equal(evalFrame.result.isError, true);
    const body = JSON.parse(evalFrame.result.content[0].text);
    assert.equal(body.error_code, "API_KEY_REQUIRED");
  });
});
