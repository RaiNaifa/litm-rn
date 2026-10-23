/**
 * Legacy item types retained in the manifest only so old worlds can load and
 * migrate them safely. They must not be offered for creation.
 */
export const EMBEDDED_ONLY = ["backpack", "hero", "theme"];

/** Number of character Theme slots, including slots prepared by Tropes. */
export const THEME_SLOT_COUNT = 4;
