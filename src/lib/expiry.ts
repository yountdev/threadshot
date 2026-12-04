const DAY_MS = 24 * 60 * 60 * 1000;

// "Expires in 12 days", counting a part day as a whole one.
export const expiresIn = (expiresAt: number, now = Date.now()) => {
  const days = Math.ceil((expiresAt - now) / DAY_MS);
  if (days <= 1) {
    return expiresAt - now < DAY_MS / 2 || days < 1 ? "Expires today" : "Expires tomorrow";
  }
  return `Expires in ${days} days`;
};
