import {
  BedrockRuntimeClient,
  ConverseStreamCommand,
} from "@aws-sdk/client-bedrock-runtime";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
} from "@aws-sdk/lib-dynamodb";

const MODEL_ID = process.env.MODEL_ID || "us.amazon.nova-lite-v1:0";
const TABLE_NAME = process.env.TABLE_NAME;

// The Function URL is public, so only allowlisted models may be invoked.
// Keep in sync with the <select> options in frontend/index.html.
const ALLOWED_MODELS = new Set([
  "us.amazon.nova-micro-v1:0",
  "us.amazon.nova-lite-v1:0",
  "us.amazon.nova-pro-v1:0",
  "us.anthropic.claude-haiku-4-5-20251001-v1:0",
  "us.anthropic.claude-sonnet-5",
]);

// Bound what we send to Bedrock (token cost) and what we store (400 KB item limit).
const MAX_CONTEXT_MESSAGES = 20;
const MAX_STORED_MESSAGES = 40;
const SESSION_TTL_DAYS = 30;

const bedrock = new BedrockRuntimeClient({});
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler = awslambda.streamifyResponse(
  async (event, responseStream) => {
    // GET ?sessionId=... returns the stored conversation so the frontend can
    // restore the chat after a page reload.
    if (event.requestContext?.http?.method === "GET") {
      const sid = (event.queryStringParameters?.sessionId || "").slice(0, 64);
      const history = sid ? await loadHistory(sid) : [];
      sendJson(responseStream, 200, {
        messages: history.map((m) => ({
          role: m.role,
          text: m.content?.[0]?.text ?? "",
        })),
      });
      return;
    }

    let body = {};
    try {
      body = JSON.parse(event.body || "{}");
    } catch {
      // fall through to the empty-message check
    }
    const message = (body.message || "").trim();
    const sessionId =
      typeof body.sessionId === "string" ? body.sessionId.slice(0, 64) : "";
    const modelId = ALLOWED_MODELS.has(body.modelId) ? body.modelId : MODEL_ID;

    if (!message) {
      sendJson(responseStream, 400, { error: "message is required" });
      return;
    }

    const history = sessionId ? await loadHistory(sessionId) : [];
    const messages = [...history, { role: "user", content: [{ text: message }] }];

    let result;
    try {
      result = await bedrock.send(
        new ConverseStreamCommand({
          modelId,
          messages: messages.slice(-MAX_CONTEXT_MESSAGES),
        })
      );
    } catch (err) {
      sendJson(responseStream, 500, { error: err.message });
      return;
    }

    // Status/headers must be set before the first write; errors after this
    // point can only surface as a truncated body.
    const stream = awslambda.HttpResponseStream.from(responseStream, {
      statusCode: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
    let reply = "";
    try {
      for await (const chunk of result.stream) {
        const text = chunk.contentBlockDelta?.delta?.text;
        if (text) {
          reply += text;
          stream.write(text);
        }
      }
      if (sessionId && reply) {
        messages.push({ role: "assistant", content: [{ text: reply }] });
        await saveHistory(sessionId, messages);
      }
    } finally {
      stream.end();
    }
  }
);

async function loadHistory(sessionId) {
  try {
    const res = await dynamo.send(
      new GetCommand({ TableName: TABLE_NAME, Key: { session_id: sessionId } })
    );
    return res.Item?.messages ?? [];
  } catch (err) {
    // History is best-effort: a DynamoDB hiccup degrades to a single-turn chat.
    console.error("loadHistory failed:", err);
    return [];
  }
}

async function saveHistory(sessionId, messages) {
  try {
    await dynamo.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          session_id: sessionId,
          messages: messages.slice(-MAX_STORED_MESSAGES),
          updated_at: new Date().toISOString(),
          expires_at:
            Math.floor(Date.now() / 1000) + SESSION_TTL_DAYS * 24 * 60 * 60,
        },
      })
    );
  } catch (err) {
    console.error("saveHistory failed:", err);
  }
}

function sendJson(responseStream, statusCode, obj) {
  const stream = awslambda.HttpResponseStream.from(responseStream, {
    statusCode,
    headers: { "Content-Type": "application/json" },
  });
  stream.write(JSON.stringify(obj));
  stream.end();
}
