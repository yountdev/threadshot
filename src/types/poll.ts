export interface PollChoice {
  label: string;
  votes?: number;
}

export interface Poll {
  choices: PollChoice[];
  totalVotes?: number;
  status?: string;
  isPartial?: boolean;
}
