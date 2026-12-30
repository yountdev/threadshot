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
    (poll.status === undefined || typeof poll.status === "string") &&
    (poll.isPartial === undefined || typeof poll.isPartial === "boolean")
  );
};

export const isPollPartial = (poll: Poll): boolean =>
  Boolean(poll.isPartial) ||
  (poll.totalVotes === undefined &&
    poll.choices.some((choice) => typeof choice.votes === "number") &&
    poll.choices.some((choice) => typeof choice.votes !== "number"));

export interface PollDisplay {
  isPartial: boolean;
  total: number | undefined;
  showResults: boolean;
  maxVotes: number;
}

export const pollDisplay = (poll: Poll): PollDisplay => {
  const isPartial = isPollPartial(poll);
  const hasPositiveVotes = poll.choices.some(
    (choice) => typeof choice.votes === "number" && choice.votes > 0
  );
  const total = isPartial
    ? undefined
    : (poll.totalVotes ??
      (poll.choices.some((choice) => typeof choice.votes === "number")
        ? poll.choices.reduce((sum, choice) => sum + (choice.votes ?? 0), 0)
        : undefined));
  const showResults =
    !isPartial && typeof total === "number" && total > 0 && hasPositiveVotes;
  const maxVotes = showResults
    ? Math.max(...poll.choices.map((choice) => choice.votes ?? 0))
    : 0;
  return {
    isPartial,
    total,
    showResults,
    maxVotes,
  };
};
