import type { RawAward } from "../../types/reddit";

export const parseAwards = (awards: RawAward[]) => awards.reduce((total, award) => total + award.count, 0);
