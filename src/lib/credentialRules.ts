// Shared by the form (so mistakes are caught before sending) and the server
// (which never trusts the client).
const CLIENT_ID_PATTERN = /^[\w-]{8,40}$/;
const CLIENT_SECRET_PATTERN = /^[\w-]{8,80}$/;

export type CredentialField = "clientId" | "clientSecret";

export interface CredentialError {
  field: CredentialField;
  message: string;
}

export const validateCredentials = (
  clientId: string,
  clientSecret?: string
): CredentialError | null => {
  if (!CLIENT_ID_PATTERN.test(clientId)) {
    return {
      field: "clientId",
      message:
        "That doesn't look like a client ID. It's the short code under your app's name on reddit.com/prefs/apps.",
    };
  }
  if (clientSecret && !CLIENT_SECRET_PATTERN.test(clientSecret)) {
    return {
      field: "clientSecret",
      message: "That doesn't look like a client secret. Leave it empty for an installed app.",
    };
  }
  return null;
};

export const checkCredentials = (
  clientId: string,
  clientSecret?: string
): string | null => validateCredentials(clientId, clientSecret)?.message ?? null;
