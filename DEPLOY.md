# Deploying the chatbot

1. Package and deploy the CloudFormation stack (this uploads the Lambda code to a managed S3 bucket automatically):

   ```
   aws cloudformation package \
     --template-file template.yaml \
     --s3-bucket <some-existing-bucket-for-artifacts> \
     --output-template-file packaged.yaml

   aws cloudformation deploy \
     --template-file packaged.yaml \
     --stack-name bedrock-chatbot \
     --capabilities CAPABILITY_IAM \
     --parameter-overrides BucketName=<your-globally-unique-frontend-bucket-name>
   ```

2. Get the outputs:

   ```
   aws cloudformation describe-stacks --stack-name bedrock-chatbot \
     --query "Stacks[0].Outputs"
   ```

   Copy the `ChatFunctionUrl` value.

3. Edit [frontend/index.html](frontend/index.html) and replace `REPLACE_WITH_LAMBDA_FUNCTION_URL` with that URL.

4. Upload the frontend to the bucket:

   ```
   aws s3 cp frontend/index.html s3://<your-frontend-bucket-name>/index.html
   ```

5. Open the `WebsiteURL` output in a browser and chat.

6. (Optional) Verify streaming from the terminal — text should arrive incrementally, not all at once:

   ```
   curl -sN <ChatFunctionUrl> \
     -H 'content-type: application/json' \
     -d '{"message": "Count slowly from 1 to 10, one number per line."}'
   ```

## Notes

- Requires Bedrock model access enabled in your account/region (Bedrock console → Model access) for the models in the UI dropdown: Nova Micro/Lite/Pro, Claude Haiku 4.5, and Claude Sonnet 5. A model without access granted returns an error bubble in the UI. The Lambda validates the requested model against an allowlist in [lambda/chat_handler.mjs](lambda/chat_handler.mjs) — keep it in sync with the dropdown in [frontend/index.html](frontend/index.html).
- The backend is a Node.js Lambda that streams via the Function URL's `RESPONSE_STREAM` invoke mode; responses are `text/plain` chunks, errors are JSON with a non-200 status.
- Conversation history is stored per `sessionId` in the DynamoDB `SessionsTable` (last 40 messages kept, 30-day TTL). The frontend keeps the session ID in `localStorage` and restores the conversation on page load (via `GET ?sessionId=...`); "New chat" starts a fresh session.
- The Lambda Function URL is public/unauthenticated (`AuthType: NONE`) for simplicity — anyone with the URL can invoke it and incur Bedrock costs. Fine for a demo; add auth before sharing broadly.
- The S3 bucket is public-read for static website hosting.
