import type { Poll, PollChoice } from "../types/poll";

const isNonNegativeNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isPollChoice = (value: unknown): value is PollChoice => {
  const choice = value as Partial<PollChoice> | null;
  return (
    typeof choice === "object" &&
    choice !== null &&
    typeof choice.label === "string" &&
    (choice.votes === undefined || isNonNegativeNumber(choice.votes))
  );
};

export const isPoll = (value: unknown): value is Poll => {
  const poll = value as Partial<Poll> | null;
  return (
    typeof poll === "object" &&
    poll !== null &&
    Array.isArray(poll.choices) &&
    poll.choices.length > 0 &&
    poll.choices.every(isPollChoice) &&
    (poll.totalVotes === undefined || isNonNegativeNumber(poll.totalVotes)) &&
    (poll.status === undefined || typeof poll.status === "string")
  );
};
