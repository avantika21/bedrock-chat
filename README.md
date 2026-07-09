# Bedrock Chat

A serverless streaming chatbot on AWS — static frontend, a single Lambda, Amazon Bedrock for inference, and DynamoDB for conversation history. No frameworks, no build step, no servers.

![Architecture](https://img.shields.io/badge/AWS-Lambda%20%7C%20Bedrock%20%7C%20DynamoDB%20%7C%20S3-orange)

## Features

- **Token streaming** — responses render word-by-word. The Lambda uses a Function URL in `RESPONSE_STREAM` mode with Bedrock's `ConverseStream` API; the browser reads the response body as a `ReadableStream`.
- **Conversation history** — each session's messages are stored in DynamoDB (last 40 messages, 30-day TTL) and replayed to the model on every turn, so the bot remembers context. Reloading the page restores the conversation.
- **Multi-conversation sidebar** — switch between past chats, ChatGPT-style. The browser keeps an index of session IDs in `localStorage`; message content is fetched from DynamoDB on demand.
- **Model picker** — swap between Amazon Nova (Micro/Lite/Pro) and Anthropic Claude (Haiku 4.5, Sonnet 5) mid-conversation. The Lambda validates the requested model against a server-side allowlist.

## Architecture

```
Browser ──► S3 static website (index.html)
   │
   ├─ POST {message, sessionId, modelId} ──► Lambda Function URL (RESPONSE_STREAM)
   │                                            │
   │   ◄─── text/plain token stream ────────────┤
   │                                            ├──► Bedrock ConverseStream
   ├─ GET ?sessionId=... ───────────────────────┤
   │   ◄─── stored conversation (JSON) ─────────┤
   │                                            └──► DynamoDB (sessions table)
```

Everything is defined in one CloudFormation template ([template.yaml](template.yaml)):

| Resource | Purpose |
|---|---|
| `FrontendBucket` | Public S3 static website hosting `index.html` |
| `ChatFunction` | Node.js 22 Lambda ([lambda/chat_handler.mjs](lambda/chat_handler.mjs)) — no dependencies to package; the AWS SDK v3 is bundled in the runtime |
| `ChatFunctionUrl` | Public Function URL, `RESPONSE_STREAM` invoke mode |
| `SessionsTable` | DynamoDB on-demand table, keyed by `session_id`, TTL on `expires_at` |

## Deploying

Prereqs: an AWS account with Bedrock **model access** enabled (Bedrock console → Model access) for the models in the UI dropdown, and an S3 bucket for CloudFormation artifacts.

```bash
aws cloudformation package \
  --template-file template.yaml \
  --s3-bucket <your-artifacts-bucket> \
  --output-template-file packaged.yaml

aws cloudformation deploy \
  --template-file packaged.yaml \
  --stack-name bedrock-chatbot \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides BucketName=<globally-unique-frontend-bucket-name>
```

Then wire up and upload the frontend:

1. Get the Function URL: `aws cloudformation describe-stacks --stack-name bedrock-chatbot --query "Stacks[0].Outputs"`
2. **Edit [frontend/index.html](frontend/index.html) and replace `REPLACE_WITH_LAMBDA_FUNCTION_URL` with your `ChatFunctionUrl`.** The URL is deliberately not committed to this repo — a Function URL with `AuthType: NONE` is effectively an open invitation to spend your Bedrock budget, so each deployment keeps its own.
3. `aws s3 cp frontend/index.html s3://<your-frontend-bucket>/index.html`
4. Open the `WebsiteURL` stack output and chat.

See [DEPLOY.md](DEPLOY.md) for details and a `curl` streaming smoke test.

## Design notes

- **Why Node.js for the Lambda?** Response streaming from a Function URL is natively supported only in the Node runtimes (`awslambda.streamifyResponse`). The Python alternative requires the Lambda Web Adapter layer and a bundled ASGI server — more moving parts for the same result.
- **Why one DynamoDB item per session (not per message)?** The access pattern is always "load the whole conversation," so a single item = one read + one write per turn. The 40-message cap keeps items far under DynamoDB's 400 KB limit; TTL cleans up abandoned sessions for free.
- **Why is the session index in `localStorage`?** The backend is unauthenticated — there is no server-side notion of *whose* session is whose. The browser holding the (unguessable UUID) session IDs is the identity. The tradeoff: history doesn't follow you across browsers.
- **Errors vs. streams:** the handler decides the HTTP status before the first byte. Failures before streaming starts return JSON with a proper status code; a failure mid-stream can only surface as a truncated response — an inherent property of HTTP streaming.

## Known limitations (read before hosting publicly)

This is a demo, and it makes demo tradeoffs:

- **The Function URL is public and unauthenticated.** Anyone with the URL can invoke Bedrock at your expense. The model allowlist caps *which* models run, not *how much*. If you host this where strangers can find it, set a Lambda [reserved concurrency](https://docs.aws.amazon.com/lambda/latest/dg/configuration-concurrency.html) and an [AWS Budget alert](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html) at minimum.
- **Session IDs are bearer tokens.** Anyone who learns a session ID can read that conversation via the GET endpoint. IDs are random UUIDs, but there is no ownership check.
- **The S3 website endpoint is HTTP-only** and CORS allows `*`.

## Productionizing checklist

What separates this demo from a real deployment, roughly in order:

1. **Auth** — Cognito (or an API key header) in front of the Function URL; scope sessions to users in DynamoDB (`user_id` partition key + GSI).
2. **Rate limiting & cost controls** — per-user throttling, reserved concurrency, budget alarms.
3. **CloudFront** in front of S3 for HTTPS and to drop the public bucket policy.
4. **Scoped IAM** — restrict `bedrock:InvokeModel*` to the allowlisted model ARNs instead of `Resource: "*"`.
5. **Observability** — log the `usage` field from Bedrock responses to CloudWatch metrics for per-model token/cost dashboards.

## License

MIT
