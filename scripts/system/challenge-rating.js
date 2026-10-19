/** Current system-wide Challenge rating ceiling. */
export const CHALLENGE_RATING_MAX = 5;
export const CHALLENGE_ADDON_RATING_MAX = 4;

/** Resolve the rating ceiling from one place for sheets and application logic. */
export function getChallengeRatingMax() {
	return CHALLENGE_RATING_MAX;
}

export function getChallengeAddonRatingMax() {
	return Math.min(CHALLENGE_ADDON_RATING_MAX, getChallengeRatingMax());
}
