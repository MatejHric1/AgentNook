// Whether the code editor holds edits that are not saved yet. The editor (files.ts) registers
// how to count them; closing a tab or quitting asks here, without having to load the editor.

let count: (root?: string) => number = () => 0;

export function setUnsavedCounter(counter: (root?: string) => number) {
  count = counter;
}

/** How many edited files are not on disk yet – in one project folder, or in all of them. */
export const unsaved = (root?: string) => count(root);
