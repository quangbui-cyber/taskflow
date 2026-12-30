type Prompt = () => Promise<boolean>;
let prompt: Prompt | undefined;

export function registerDiscardPrompt(handler: Prompt) {
  prompt = handler;
  return () => { if (prompt === handler) prompt = undefined; };
}

/** Fail closed if the app confirmation host has not mounted. */
export function askToDiscardChanges(): Promise<boolean> {
  return prompt ? prompt() : Promise.resolve(false);
}
