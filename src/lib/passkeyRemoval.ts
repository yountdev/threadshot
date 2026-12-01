export const LAST_PASSKEY_MESSAGE = "Add another passkey before removing this one.";

// The last passkey can never be removed, so an account can always be signed in to.
export const passkeyRemovalBlock = (passkeyCount: number) =>
  passkeyCount <= 1 ? LAST_PASSKEY_MESSAGE : null;

export const passkeyRemovalWarning = (recoveryCodesLeft: number) => {
  const base = "It stops signing you in, and every other device is signed out.";
  return recoveryCodesLeft > 0
    ? `${base} Remove it from that device or password manager too.`
    : `${base} You have no recovery codes left, so make new ones below in case you lose your other passkeys.`;
};
