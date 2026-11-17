import { describe, expect, it } from "vitest";
import { Credentials } from "./credentials.js";

const KEY = "sk-ant-api03-0123456789abcdefWXYZ";

function withKey(): Credentials {
  const credentials = new Credentials([{ id: "anthropic", defaultModel: "model" }]);
  credentials.replace({
    keys: { anthropic: KEY },
    agreed: ["anthropic"],
    endpoints: [],
    refused: [],
  });
  return credentials;
}

describe("credential redaction", () => {
  it("removes a key that a provider masked with an ellipsis or asterisks", () => {
    const credentials = withKey();
    for (const masked of ["sk-ant…WXYZ", "sk-ant-api03-…", "sk-****WXYZ"]) {
      const text = credentials.redact(`401 invalid x-api-key: ${masked}`);
      expect(text).toBe("401 invalid x-api-key: [credential]");
    }
  });

  it("removes a key the reader replaced or removed while a call was running", () => {
    const credentials = withKey();
    credentials.replace({ keys: {}, agreed: ["anthropic"], endpoints: [], refused: [] });
    expect(credentials.redact(`The key ${KEY} is not valid.`)).toBe(
      "The key [credential] is not valid.",
    );
  });

  it("keeps ordinary words of an error message", () => {
    const credentials = withKey();
    const message = "429 Rate limit exceeded for organization; retry after 30 seconds.";
    expect(credentials.redact(message)).toBe(message);
  });
});
