import boto3

MODEL_ID = "us.amazon.nova-lite-v1:0"

def main():
    client = boto3.client("bedrock-runtime", region_name="us-east-1")

    response = client.converse(
        modelId=MODEL_ID,
        messages=[
            {
                "role": "user",
                "content": [{"text": "Write a haiku about the ocean."}],
            }
        ],
    )

    print(response["output"]["message"]["content"][0]["text"])


if __name__ == "__main__":
    main()
